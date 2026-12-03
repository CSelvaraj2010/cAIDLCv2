import { Buffer } from "node:buffer";
import type { Pool, PoolClient } from "pg";
import {
  bodyDigest,
  SYSTEM_WORKFLOW_ID,
  blockListingSchema,
  blockRefSchema,
  blockTypeSchema,
  catalogOwnerSchema,
  CatalogConflict,
  CatalogError,
  newBlockIdSchema,
  newWorkflowIdSchema,
  normalizeDraft,
  overlayBlocks,
  phaseIds,
  workflowVisibleTo,
  workflowDraftSchema,
  systemBaselineSchema,
  workflowCompositionSchema,
  workflowPinSchema,
  workflowVersionSchema,
  type BlockListing,
  type BlockRef,
  type BlockType,
  type ForkListing,
  type ResolvedBlock,
  type WorkflowDraft,
  type Catalog,
  type BaselineBlock,
  type CatalogOwner,
  type RuleRef,
  type SystemBaseline,
  type WorkflowComposition,
  type WorkflowHead,
  type WorkflowPin,
  type WorkflowVersion,
} from "@caidlc/core";
import { catalogSchemaSql, tenantOwnerSql } from "./schema.js";

const SEED_LOCK = 81421001;
/** Serializes tenant writes (ADR 0004): forks, block edits, and workflow saves. */
const WRITE_LOCK = 81421002;
const SYSTEM_OWNER = "SYSTEM";

/** A tenant id as a catalog owner. SYSTEM is never written by a tenant. */
function tenantOwner(tenantId: string): string {
  const parsed = catalogOwnerSchema.parse(tenantId);
  if (parsed === SYSTEM_OWNER) throw new CatalogError("SYSTEM blocks and versions are imported, never edited");
  return parsed;
}

type WorkflowRow = {
  owner: string;
  workflow_id: string;
  version: number | string;
  latest: boolean;
  repository: string | null;
  commit: string | null;
  source_digest: string | null;
  parent_owner: string | null;
  parent_workflow_id: string | null;
  parent_version: number | string | null;
  saved_by: string | null;
  saved_at: Date | string | null;
  note: string | null;
  started: string | null;
};

const WORKFLOW_COLUMNS = `owner, workflow_id, version, latest, repository, commit, source_digest,
  parent_owner, parent_workflow_id, parent_version, saved_by, saved_at, note, started`;

function toVersion(row: WorkflowRow): WorkflowVersion {
  if (row.owner === SYSTEM_OWNER) {
    return workflowVersionSchema.parse({
      owner: row.owner,
      workflowId: row.workflow_id,
      version: Number(row.version),
      latest: row.latest,
      repository: row.repository,
      commit: row.commit,
      sourceDigest: row.source_digest,
    });
  }
  return workflowVersionSchema.parse({
    owner: row.owner,
    workflowId: row.workflow_id,
    version: Number(row.version),
    latest: row.latest,
    parent: { owner: row.parent_owner, workflowId: row.parent_workflow_id, version: Number(row.parent_version) },
    savedBy: row.saved_by,
    savedAt: row.saved_at instanceof Date ? row.saved_at.toISOString() : String(row.saved_at ?? ""),
    note: row.note,
    started: row.started,
  });
}

type BlockHead = {
  version: number | string;
  digest: string;
};

export class PostgresCatalog implements Catalog {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(catalogSchemaSql);
    await this.pool.query(tenantOwnerSql);
  }

  async seedSystemBaseline(baseline: SystemBaseline): Promise<WorkflowPin> {
    const parsed = systemBaselineSchema.parse(baseline);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock($1)", [SEED_LOCK]);
      const existing = await client.query<WorkflowRow>(
        `select ${WORKFLOW_COLUMNS}
         from workflows
         where owner = $1 and workflow_id = $2 and commit = $3`,
        [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID, parsed.commit],
      );
      const found = existing.rows[0];
      if (found) {
        if (found.source_digest !== parsed.sourceDigest) {
          await extendPinnedBaseline(client, parsed, Number(found.version));
        }
        await client.query("commit");
        return workflowPinSchema.parse({
          owner: SYSTEM_OWNER,
          workflowId: SYSTEM_WORKFLOW_ID,
          version: Number(found.version),
        });
      }
      const blockVersions = new Map<string, number>();
      for (const block of parsed.blocks) {
        blockVersions.set(`${block.type}:${block.id}`, await storeBlock(client, block));
      }
      const versionRow = await client.query<{ version: number | string }>(
        `select coalesce(max(version), 0) + 1 as version
         from workflows
         where owner = $1 and workflow_id = $2`,
        [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID],
      );
      const version = Number(versionRow.rows[0]?.version ?? 1);
      await client.query(
        `update workflows set latest = false where owner = $1 and workflow_id = $2 and latest`,
        [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID],
      );
      await client.query(
        `insert into workflows (owner, workflow_id, version, latest, repository, commit, source_digest)
         values ($1, $2, $3, true, $4, $5, $6)`,
        [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID, version, parsed.repository, parsed.commit, parsed.sourceDigest],
      );
      for (const [position, phaseId] of parsed.phases.entries()) {
        await client.query(
          `insert into workflow_phases (owner, workflow_id, version, phase_id, position)
           values ($1, $2, $3, $4, $5)`,
          [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID, version, phaseId, position],
        );
      }
      for (const placement of parsed.placements) {
        const blockVersion = requiredVersion(blockVersions, "stage", placement.stageId);
        await client.query(
          `insert into workflow_placements (
             owner, workflow_id, version, stage_id, phase_id, position,
             block_owner, block_type, block_version, scopes
           ) values ($1, $2, $3, $4, $5, $6, $7, 'stage', $8, $9::jsonb)`,
          [
            SYSTEM_OWNER,
            SYSTEM_WORKFLOW_ID,
            version,
            placement.stageId,
            placement.phaseId,
            placement.position,
            SYSTEM_OWNER,
            blockVersion,
            JSON.stringify(placement.scopes),
          ],
        );
      }
      for (const scopeId of parsed.scopeIds) {
        const blockVersion = requiredVersion(blockVersions, "scope", scopeId);
        await client.query(
          `insert into workflow_scope_refs (
             owner, workflow_id, version, scope_id, block_owner, block_type, block_version
           ) values ($1, $2, $3, $4, $5, 'scope', $6)`,
          [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID, version, scopeId, SYSTEM_OWNER, blockVersion],
        );
      }
      await insertRuleRefs(client, version, parsed.ruleRefs, blockVersions);
      await client.query("commit");
      return workflowPinSchema.parse({
        owner: SYSTEM_OWNER,
        workflowId: SYSTEM_WORKFLOW_ID,
        version,
      });
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async latestPin(owner: CatalogOwner, workflowId: string): Promise<WorkflowPin | undefined> {
    const parsedOwner = catalogOwnerSchema.parse(owner);
    const parsedWorkflowId = workflowPinSchema.shape.workflowId.parse(workflowId);
    const result = await this.pool.query<{ version: number | string }>(
      `select version
       from workflows
       where owner = $1 and workflow_id = $2 and latest`,
      [parsedOwner, parsedWorkflowId],
    );
    const version = result.rows[0]?.version;
    if (version === undefined) {
      return undefined;
    }
    return workflowPinSchema.parse({
      owner: parsedOwner,
      workflowId: parsedWorkflowId,
      version: Number(version),
    });
  }

  async getWorkflow(pin: WorkflowPin): Promise<WorkflowVersion | undefined> {
    const parsed = workflowPinSchema.parse(pin);
    const result = await this.pool.query<WorkflowRow>(
      `select ${WORKFLOW_COLUMNS}
       from workflows
       where owner = $1 and workflow_id = $2 and version = $3`,
      [parsed.owner, parsed.workflowId, parsed.version],
    );
    const row = result.rows[0];
    return row ? toVersion(row) : undefined;
  }

  async listWorkflows(owner: CatalogOwner, workflowId: string): Promise<WorkflowVersion[]> {
    const parsedOwner = catalogOwnerSchema.parse(owner);
    const result = await this.pool.query<WorkflowRow>(
      `select ${WORKFLOW_COLUMNS}
       from workflows
       where owner = $1 and workflow_id = $2
       order by version desc`,
      [parsedOwner, workflowPinSchema.shape.workflowId.parse(workflowId)],
    );
    return result.rows.map(toVersion);
  }

  async editBase(tenantId: string, workflowId: string): Promise<WorkflowPin | undefined> {
    return editBase(this.pool, tenantOwner(tenantId), workflowPinSchema.shape.workflowId.parse(workflowId));
  }

  async resolveBlocks(owner: CatalogOwner): Promise<ResolvedBlock[]> {
    const parsedOwner = catalogOwnerSchema.parse(owner);
    const system = await this.listBlocks("SYSTEM");
    const forks = parsedOwner === SYSTEM_OWNER ? [] : await listForks(this.pool, parsedOwner);
    return overlayBlocks(parsedOwner, system, forks);
  }

  async forkBlock(input: { tenantId: string; type: BlockType; id: string; by?: string | null }): Promise<BlockRef> {
    const type = blockTypeSchema.parse(input.type);
    const owner = tenantOwner(input.tenantId);
    return this.write(async (client) => {
      const fork = await head(client, owner, type, input.id);
      if (fork) return ref(owner, type, input.id, Number(fork.version));
      const system = await head(client, SYSTEM_OWNER, type, input.id);
      if (!system) throw new CatalogError(`There is no SYSTEM ${type} block ${input.id} to fork`);
      await client.query(
        `insert into blocks (owner, block_type, block_id, version, latest, digest, source_path, based_on, saved_by)
         values ($1, $2, $3, 1, true, $4, $5, $6, $7)`,
        [owner, type, input.id, system.digest, system.source_path, Number(system.version), input.by ?? null],
      );
      return ref(owner, type, input.id, 1);
    });
  }

  async createBlock(input: { tenantId: string; type: BlockType; id: string; body: string; by?: string | null }): Promise<BlockRef> {
    const type = blockTypeSchema.parse(input.type);
    const owner = tenantOwner(input.tenantId);
    const parsedId = newBlockIdSchema.safeParse(input.id);
    if (!parsedId.success) throw new CatalogError(parsedId.error.issues[0]?.message ?? "That block id is not allowed");
    const id = parsedId.data;
    if (input.body.trim().length === 0) throw new CatalogError(`A ${type} block needs a body`);
    return this.write(async (client) => {
      if (await head(client, SYSTEM_OWNER, type, id)) {
        throw new CatalogError(`SYSTEM already has a ${type} ${id}: fork it to change it, or choose another id`);
      }
      if (await head(client, owner, type, id)) throw new CatalogError(`This tenant already has a ${type} ${id}`);
      const digest = bodyDigest(input.body);
      await client.query(`insert into blobs (digest, byte_count, body) values ($1, $2, $3) on conflict (digest) do nothing`, [
        digest,
        Buffer.byteLength(input.body, "utf8"),
        input.body,
      ]);
      await client.query(
        `insert into blocks (owner, block_type, block_id, version, latest, digest, source_path, based_on, saved_by)
         values ($1, $2, $3, 1, true, $4, $5, null, $6)`,
        [owner, type, id, digest, `tenant/${type}s/${id}.md`, input.by ?? null],
      );
      return ref(owner, type, id, 1);
    });
  }

  async saveBlock(input: { tenantId: string; type: BlockType; id: string; body: string; from?: number; by?: string | null }): Promise<BlockRef> {
    const type = blockTypeSchema.parse(input.type);
    const owner = tenantOwner(input.tenantId);
    if (input.body.trim().length === 0) throw new CatalogError(`A ${type} block needs a body`);
    return this.write(async (client) => {
      const fork = await head(client, owner, type, input.id);
      if (!fork) throw new CatalogError(`Fork ${type} ${input.id} before editing it: SYSTEM blocks stay read-only`);
      if (input.from !== undefined && input.from !== Number(fork.version)) {
        throw new CatalogConflict(
          `${type} ${input.id} is at version ${fork.version}; this edit started from version ${input.from}. Reload it and edit again.`,
          Number(fork.version),
        );
      }
      return writeForkVersion(client, owner, type, input.id, input.body, fork, fork.based_on === null ? null : Number(fork.based_on), input.by ?? null);
    });
  }

  async revertBlock(input: { tenantId: string; type: BlockType; id: string; by?: string | null }): Promise<BlockRef> {
    const type = blockTypeSchema.parse(input.type);
    const owner = tenantOwner(input.tenantId);
    return this.write(async (client) => {
      const fork = await head(client, owner, type, input.id);
      if (!fork) throw new CatalogError(`${type} ${input.id} has no fork to revert`);
      const system = await head(client, SYSTEM_OWNER, type, input.id);
      if (!system) throw new CatalogError(`There is no SYSTEM ${type} block ${input.id} to revert to`);
      const body = await client.query<{ body: string }>("select body from blobs where digest = $1", [system.digest]);
      return writeForkVersion(client, owner, type, input.id, body.rows[0]?.body ?? "", fork, Number(system.version), input.by ?? null);
    });
  }

  async listWorkflowHeads(tenantId: string): Promise<WorkflowHead[]> {
    const owner = tenantOwner(tenantId);
    const result = await this.pool.query<{
      owner: string;
      workflow_id: string;
      latest: number | string;
      versions: number | string;
      started: string | null;
      parent_owner: string | null;
      parent_workflow_id: string | null;
      parent_version: number | string | null;
      saved_at: Date | null;
      saved_by: string | null;
    }>(
      `select w.owner, w.workflow_id, w.version as latest,
              (select count(*) from workflows v where v.owner = w.owner and v.workflow_id = w.workflow_id) as versions,
              first.started, first.parent_owner, first.parent_workflow_id, first.parent_version, w.saved_at, w.saved_by
       from workflows w
       left join workflows first on first.owner = w.owner and first.workflow_id = w.workflow_id and first.version = 1
       where w.latest and w.retired_at is null and (w.owner = $1 or (w.owner = $2 and w.workflow_id = $3))
       order by case when w.owner = $2 then 0 when w.workflow_id = $3 then 1 else 2 end, w.saved_at desc, w.workflow_id`,
      [owner, SYSTEM_OWNER, SYSTEM_WORKFLOW_ID],
    );
    return result.rows.map((row) => ({
      workflowId: row.workflow_id,
      owner: catalogOwnerSchema.parse(row.owner),
      latest: Number(row.latest),
      versions: Number(row.versions),
      started: row.started === "fork" || row.started === "blank" ? row.started : null,
      origin:
        row.started === "fork" && row.parent_owner && row.parent_workflow_id && row.parent_version !== null
          ? workflowPinSchema.parse({ owner: row.parent_owner, workflowId: row.parent_workflow_id, version: Number(row.parent_version) })
          : null,
      savedAt: row.saved_at ? row.saved_at.toISOString() : null,
      savedBy: row.saved_by,
    }));
  }

  async createWorkflow(input: { tenantId: string; workflowId: string; from: WorkflowPin | null; by?: string | null; note?: string | null }): Promise<WorkflowPin> {
    const owner = tenantOwner(input.tenantId);
    const parsedId = newWorkflowIdSchema.safeParse(input.workflowId);
    if (!parsedId.success) throw new CatalogError(parsedId.error.issues[0]?.message ?? "That workflow id is not allowed");
    const workflowId = parsedId.data;
    return this.write(async (client) => {
      const taken = await client.query<{ retired: boolean }>(
        `select bool_or(retired_at is not null) as retired from workflows where workflow_id = $1 and owner in ($2, $3) having count(*) > 0`,
        [workflowId, owner, SYSTEM_OWNER],
      );
      if (taken.rows[0]) {
        throw new CatalogError(
          taken.rows[0].retired ? `${workflowId} was used by a deleted workflow; choose another id` : `There is already a workflow ${workflowId}`,
        );
      }
      let stored: ReturnType<typeof normalizeDraft>;
      let parent: WorkflowPin;
      if (input.from) {
        const from = workflowPinSchema.parse(input.from);
        if (!workflowVisibleTo(from, input.tenantId)) throw new CatalogError("That workflow belongs to another tenant");
        const source = await this.getComposition(from);
        if (!source) throw new CatalogError(`The catalog has no ${from.workflowId} version ${from.version}`);
        parent = from;
        stored = normalizeDraft(
          workflowDraftSchema.parse({
            workflowId,
            parent: from,
            phases: source.phases.slice().sort((left, right) => left.position - right.position).map((phase) => phase.phaseId),
            phaseNames: Object.fromEntries(source.phases.filter((phase) => phase.name).map((phase) => [phase.phaseId, phase.name as string])),
            placements: source.placements.map(({ stageId, phaseId, position, scopes }) => ({ stageId, phaseId, position, scopes })),
            scopeIds: source.scopeIds,
            ruleRefs: source.ruleRefs,
          }),
        );
      } else {
        // Blank (as the sample's Start blank): the default phase skeleton and the SYSTEM scopes, no stages.
        const system = await editBase(client, SYSTEM_OWNER, SYSTEM_WORKFLOW_ID);
        const source = system ? await this.getComposition(system) : undefined;
        if (!system || !source) throw new CatalogError(`SYSTEM ${SYSTEM_WORKFLOW_ID} is not in the catalog`);
        parent = system;
        stored = { phases: [...phaseIds], phaseNames: {}, placements: [], scopeIds: source.scopeIds, ruleRefs: [] };
      }
      await insertVersion(client, owner, workflowId, 1, parent, stored, input.by ?? null, input.note ?? null, input.from ? "fork" : "blank");
      return workflowPinSchema.parse({ owner, workflowId, version: 1 });
    });
  }

  async deleteWorkflow(input: { tenantId: string; workflowId: string }): Promise<void> {
    const owner = tenantOwner(input.tenantId);
    if (input.workflowId === SYSTEM_WORKFLOW_ID) {
      throw new CatalogError(`${SYSTEM_WORKFLOW_ID} is the SYSTEM workflow; a tenant's saves of it are its versions, not a workflow to delete`);
    }
    await this.write(async (client) => {
      const result = await client.query(
        "update workflows set retired_at = now() where owner = $1 and workflow_id = $2 and retired_at is null",
        [owner, input.workflowId],
      );
      if (result.rowCount === 0) throw new CatalogError(`There is no workflow ${input.workflowId} to delete`);
    });
  }

  async saveWorkflow(tenantId: string, input: WorkflowDraft, by?: string | null): Promise<WorkflowPin> {
    const owner = tenantOwner(tenantId);
    const draft = workflowDraftSchema.parse(input);
    const stored = normalizeDraft(draft);
    return this.write(async (client) => {
      const base = await editBase(client, owner, draft.workflowId);
      const parent = draft.parent;
      if (!base || base.owner !== parent.owner || base.workflowId !== parent.workflowId || base.version !== parent.version) {
        throw new CatalogConflict(
          base
            ? `The workflow is now at ${base.owner} version ${base.version}; this edit started from ${parent.owner} version ${parent.version}. Reload it and edit again.`
            : `There is no ${draft.workflowId} workflow to edit`,
          base?.owner === owner ? base.version : null,
        );
      }
      const next = await client.query<{ version: number | string }>(
        `select coalesce(max(version), 0) + 1 as version from workflows where owner = $1 and workflow_id = $2`,
        [owner, draft.workflowId],
      );
      const version = Number(next.rows[0]?.version ?? 1);
      await insertVersion(client, owner, draft.workflowId, version, parent, stored, by ?? null, draft.note ?? null, null);
      return workflowPinSchema.parse({ owner, workflowId: draft.workflowId, version });
    });
  }

  /** One default write in a transaction under the write lock. */
  private async write<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock($1)", [WRITE_LOCK]);
      const result = await work(client);
      await client.query("commit");
      return result;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async getComposition(pin: WorkflowPin): Promise<WorkflowComposition | undefined> {
    const parsed = workflowPinSchema.parse(pin);
    const header = await this.getWorkflow(parsed);
    if (!header) {
      return undefined;
    }
    const phases = await this.pool.query<{ phase_id: string; position: number | string; name: string | null }>(
      `select phase_id, position, name
       from workflow_phases
       where owner = $1 and workflow_id = $2 and version = $3
       order by position`,
      [parsed.owner, parsed.workflowId, parsed.version],
    );
    const placements = await this.pool.query<{
      stage_id: string;
      phase_id: string;
      position: number | string;
      scopes: unknown;
      block_owner: string;
      block_version: number | string;
    }>(
      `select stage_id, phase_id, position, scopes, block_owner, block_version
       from workflow_placements
       where owner = $1 and workflow_id = $2 and version = $3`,
      [parsed.owner, parsed.workflowId, parsed.version],
    );
    const scopes = await this.pool.query<{ scope_id: string }>(
      `select scope_id
       from workflow_scope_refs
       where owner = $1 and workflow_id = $2 and version = $3
       order by scope_id`,
      [parsed.owner, parsed.workflowId, parsed.version],
    );
    const rules = await this.pool.query<{ layer: string; rule_id: string }>(
      `select layer, rule_id
       from workflow_rule_refs
       where owner = $1 and workflow_id = $2 and version = $3
       order by case layer
         when 'org' then 0
         when 'team' then 1
         when 'project' then 2
         when 'phase' then 3
         else 4
       end, rule_id`,
      [parsed.owner, parsed.workflowId, parsed.version],
    );
    return workflowCompositionSchema.parse({
      pin: { owner: header.owner, workflowId: header.workflowId, version: header.version },
      phases: phases.rows.map((row) => ({
        phaseId: row.phase_id,
        position: Number(row.position),
        name: row.name,
      })),
      placements: placements.rows.map((row) => ({
        stageId: row.stage_id,
        phaseId: row.phase_id,
        position: Number(row.position),
        scopes: row.scopes,
        blockOwner: row.block_owner,
        blockVersion: Number(row.block_version),
      })),
      scopeIds: scopes.rows.map((row) => row.scope_id),
      ruleRefs: rules.rows.map((row) => ({ layer: row.layer, ruleId: row.rule_id })),
    });
  }

  async getBlock(ref: BlockRef): Promise<string | undefined> {
    const parsed = blockRefSchema.parse(ref);
    const result = await this.pool.query<{ body: string }>(
      `select blobs.body
       from blocks
       join blobs on blobs.digest = blocks.digest
       where blocks.owner = $1
         and blocks.block_type = $2
         and blocks.block_id = $3
         and blocks.version = $4`,
      [parsed.owner, parsed.type, parsed.id, parsed.version],
    );
    return result.rows[0]?.body;
  }

  async listBlocks(owner: CatalogOwner): Promise<BlockListing[]> {
    const parsedOwner = catalogOwnerSchema.parse(owner);
    const result = await this.pool.query<{
      block_type: string;
      block_id: string;
      version: number | string;
      source_path: string;
    }>(
      `select block_type, block_id, version, source_path
       from blocks
       where owner = $1 and latest
       order by block_type, block_id`,
      [parsedOwner],
    );
    return result.rows.map((row) => blockListingSchema.parse({
      type: row.block_type,
      id: row.block_id,
      version: Number(row.version),
      sourcePath: row.source_path,
    }));
  }
}

type Queryable = Pick<Pool, "query"> | PoolClient;

type HeadRow = { version: number | string; digest: string; source_path: string; based_on: number | string | null };

async function head(client: Queryable, owner: string, type: string, id: string): Promise<HeadRow | undefined> {
  const result = await client.query<HeadRow>(
    `select version, digest, source_path, based_on from blocks
     where owner = $1 and block_type = $2 and block_id = $3 and latest`,
    [owner, type, id],
  );
  return result.rows[0];
}

function ref(owner: CatalogOwner, type: BlockType, id: string, version: number): BlockRef {
  return blockRefSchema.parse({ owner, type, id, version });
}

async function listForks(client: Queryable, owner: string): Promise<ForkListing[]> {
  const result = await client.query<{ block_type: string; block_id: string; version: number | string; source_path: string; based_on: number | string | null }>(
    `select block_type, block_id, version, source_path, based_on from blocks where owner = $1 and latest order by block_type, block_id`,
    [owner],
  );
  return result.rows.map((row) => ({
    ...blockListingSchema.parse({ type: row.block_type, id: row.block_id, version: Number(row.version), sourcePath: row.source_path }),
    basedOn: row.based_on === null ? null : Number(row.based_on),
  }));
}

/**
 * The latest version of a workflow for an owner: the owner's own, else SYSTEM's of the same id (slice 48: only a
 * SYSTEM workflow falls back; a tenant's own workflow has no SYSTEM version). A deleted workflow has none.
 */
async function editBase(client: Queryable, owner: string, workflowId: string): Promise<WorkflowPin | undefined> {
  const result = await client.query<{ owner: string; workflow_id: string; version: number | string }>(
    `select owner, workflow_id, version from workflows
     where latest and workflow_id = $2 and ((owner = $1 and retired_at is null) or owner = $3)
       and not exists (select 1 from workflows r where r.owner = $1 and r.workflow_id = $2 and r.retired_at is not null)
     order by case when owner = $1 then 0 else 1 end
     limit 1`,
    [owner, workflowId, SYSTEM_OWNER],
  );
  const row = result.rows[0];
  return row ? workflowPinSchema.parse({ owner: row.owner, workflowId: row.workflow_id, version: Number(row.version) }) : undefined;
}

/**
 * Writes one tenant version: its header (the new latest), phases, and each placement, scope and rule pinned to the
 * tenant's fork head or the SYSTEM head.
 */
async function insertVersion(
  client: PoolClient,
  owner: string,
  workflowId: string,
  version: number,
  parent: WorkflowPin,
  stored: ReturnType<typeof normalizeDraft>,
  by: string | null,
  note: string | null,
  started: "fork" | "blank" | null,
): Promise<void> {
  const pinned = async (type: BlockType, id: string): Promise<{ owner: string; version: number }> => {
    const fork = await head(client, owner, type, id);
    if (fork) return { owner, version: Number(fork.version) };
    const system = await head(client, SYSTEM_OWNER, type, id);
    if (system) return { owner: SYSTEM_OWNER, version: Number(system.version) };
    throw new CatalogError(`The catalog has no ${type} block ${id}`);
  };
  await client.query(`update workflows set latest = false where owner = $1 and workflow_id = $2 and latest`, [owner, workflowId]);
  await client.query(
    `insert into workflows (owner, workflow_id, version, latest, parent_owner, parent_workflow_id, parent_version, saved_by, note, started)
     values ($1, $2, $3, true, $4, $5, $6, $7, $8, $9)`,
    [owner, workflowId, version, parent.owner, parent.workflowId, parent.version, by, note, started],
  );
  for (const [position, phaseId] of stored.phases.entries()) {
    await client.query(`insert into workflow_phases (owner, workflow_id, version, phase_id, position, name) values ($1, $2, $3, $4, $5, $6)`, [
      owner,
      workflowId,
      version,
      phaseId,
      position,
      stored.phaseNames[phaseId] ?? null,
    ]);
  }
  for (const placement of stored.placements) {
    const block = await pinned("stage", placement.stageId);
    await client.query(
      `insert into workflow_placements (
         owner, workflow_id, version, stage_id, phase_id, position, block_owner, block_type, block_version, scopes
       ) values ($1, $2, $3, $4, $5, $6, $7, 'stage', $8, $9::jsonb)`,
      [owner, workflowId, version, placement.stageId, placement.phaseId, placement.position, block.owner, block.version, JSON.stringify(placement.scopes)],
    );
  }
  for (const scopeId of stored.scopeIds) {
    const block = await pinned("scope", scopeId);
    await client.query(
      `insert into workflow_scope_refs (owner, workflow_id, version, scope_id, block_owner, block_type, block_version)
       values ($1, $2, $3, $4, $5, 'scope', $6)`,
      [owner, workflowId, version, scopeId, block.owner, block.version],
    );
  }
  for (const rule of stored.ruleRefs) {
    const block = await pinned("rule", rule.ruleId);
    await client.query(
      `insert into workflow_rule_refs (owner, workflow_id, version, layer, rule_id, block_owner, block_type, block_version)
       values ($1, $2, $3, $4, $5, $6, 'rule', $7)`,
      [owner, workflowId, version, rule.layer, rule.ruleId, block.owner, block.version],
    );
  }
}

/** A new fork version with these bytes, or the head when they are the head's bytes. */
async function writeForkVersion(
  client: PoolClient,
  owner: string,
  type: BlockType,
  id: string,
  body: string,
  fork: HeadRow,
  basedOn: number | null,
  by: string | null,
): Promise<BlockRef> {
  const digest = bodyDigest(body);
  if (digest === fork.digest) return ref(owner, type, id, Number(fork.version));
  await client.query(
    `insert into blobs (digest, byte_count, body) values ($1, $2, $3) on conflict (digest) do nothing`,
    [digest, Buffer.byteLength(body, "utf8"), body],
  );
  const version = Number(fork.version) + 1;
  await client.query(`update blocks set latest = false where owner = $1 and block_type = $2 and block_id = $3 and latest`, [owner, type, id]);
  await client.query(
    `insert into blocks (owner, block_type, block_id, version, latest, digest, source_path, based_on, saved_by)
     values ($1, $2, $3, $4, true, $5, $6, $7, $8)`,
    [owner, type, id, version, digest, fork.source_path, basedOn, by],
  );
  return ref(owner, type, id, version);
}

async function extendPinnedBaseline(client: PoolClient, parsed: SystemBaseline, version: number): Promise<void> {
  await assertPinnedComposition(client, parsed, version);
  const blockVersions = new Map<string, number>();
  for (const block of parsed.blocks) {
    if (block.type === "stage" || block.type === "scope") {
      continue;
    }
    blockVersions.set(`${block.type}:${block.id}`, await storeBlock(client, block));
  }
  await insertRuleRefs(client, version, parsed.ruleRefs, blockVersions);
  await client.query(
    `update workflows
     set source_digest = $4
     where owner = $1 and workflow_id = $2 and version = $3`,
    [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID, version, parsed.sourceDigest],
  );
}

async function assertPinnedComposition(client: PoolClient, parsed: SystemBaseline, version: number): Promise<void> {
  for (const block of parsed.blocks) {
    if (block.type !== "stage" && block.type !== "scope") {
      continue;
    }
    const head = await client.query<BlockHead>(
      `select version, digest
       from blocks
       where owner = $1 and block_type = $2 and block_id = $3 and latest`,
      [SYSTEM_OWNER, block.type, block.id],
    );
    const found = head.rows[0];
    if (!found || found.digest !== bodyDigest(block.body)) {
      throw new Error(`${block.type} block ${block.id} is not the pinned workflow's bytes`);
    }
  }
  const placements = await client.query<{
    stage_id: string;
    phase_id: string;
    position: number | string;
    scopes: Record<string, string>;
  }>(
    `select stage_id, phase_id, position, scopes
     from workflow_placements
     where owner = $1 and workflow_id = $2 and version = $3`,
    [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID, version],
  );
  if (placements.rows.length !== parsed.placements.length) {
    throw new Error(`Workflow ${SYSTEM_WORKFLOW_ID} commit ${parsed.commit} placements differ`);
  }
  const byStage = new Map(placements.rows.map((row) => [row.stage_id, row]));
  for (const placement of parsed.placements) {
    const row = byStage.get(placement.stageId);
    const scopes = row?.scopes ?? {};
    const keys = Object.keys(placement.scopes).sort();
    const stored = Object.keys(scopes).sort();
    const sameScopes = keys.length === stored.length && keys.every((key, index) => key === stored[index] && scopes[key] === placement.scopes[key]);
    if (!row || row.phase_id !== placement.phaseId || Number(row.position) !== placement.position || !sameScopes) {
      throw new Error(`Workflow ${SYSTEM_WORKFLOW_ID} commit ${parsed.commit} placements differ`);
    }
  }
  const scopeRefs = await client.query<{ scope_id: string }>(
    `select scope_id
     from workflow_scope_refs
     where owner = $1 and workflow_id = $2 and version = $3`,
    [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID, version],
  );
  const storedIds = scopeRefs.rows.map((row) => row.scope_id).sort();
  const expectedIds = [...parsed.scopeIds].sort();
  if (storedIds.length !== expectedIds.length || storedIds.some((id, index) => id !== expectedIds[index])) {
    throw new Error(`Workflow ${SYSTEM_WORKFLOW_ID} commit ${parsed.commit} scope refs differ`);
  }
  const ruleRows = await client.query<{ layer: string; rule_id: string; block_version: number | string }>(
    `select layer, rule_id, block_version
     from workflow_rule_refs
     where owner = $1 and workflow_id = $2 and version = $3`,
    [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID, version],
  );
  for (const row of ruleRows.rows) {
    const ref = parsed.ruleRefs.find((item) => item.layer === row.layer && item.ruleId === row.rule_id);
    const block = parsed.blocks.find((item) => item.type === "rule" && item.id === row.rule_id);
    if (!ref || !block) {
      throw new Error(`rule block ${row.rule_id} is not the pinned workflow's bytes`);
    }
    const pinned = await client.query<{ digest: string }>(
      `select digest
       from blocks
       where owner = $1 and block_type = 'rule' and block_id = $2 and version = $3`,
      [SYSTEM_OWNER, row.rule_id, row.block_version],
    );
    if (pinned.rows[0]?.digest !== bodyDigest(block.body)) {
      throw new Error(`rule block ${row.rule_id} is not the pinned workflow's bytes`);
    }
  }
}

async function storeBlock(client: PoolClient, block: BaselineBlock): Promise<number> {
  const digest = bodyDigest(block.body);
  await client.query(
    `insert into blobs (digest, byte_count, body)
     values ($1, $2, $3)
     on conflict (digest) do nothing`,
    [digest, Buffer.byteLength(block.body, "utf8"), block.body],
  );
  const resolved = await nextBlockVersion(client, block.type, block.id, digest);
  if (resolved.insert) {
    await client.query(
      `update blocks
       set latest = false
       where owner = $1 and block_type = $2 and block_id = $3 and latest`,
      [SYSTEM_OWNER, block.type, block.id],
    );
    await client.query(
      `insert into blocks (owner, block_type, block_id, version, latest, digest, source_path)
       values ($1, $2, $3, $4, true, $5, $6)`,
      [SYSTEM_OWNER, block.type, block.id, resolved.version, digest, block.sourcePath],
    );
  }
  return resolved.version;
}

async function insertRuleRefs(
  client: PoolClient,
  version: number,
  refs: readonly RuleRef[],
  versions: ReadonlyMap<string, number>,
): Promise<void> {
  for (const ref of refs) {
    const blockVersion = requiredVersion(versions, "rule", ref.ruleId);
    await client.query(
      `insert into workflow_rule_refs (
         owner, workflow_id, version, layer, rule_id, block_owner, block_type, block_version
       ) values ($1, $2, $3, $4, $5, $6, 'rule', $7)
       on conflict (owner, workflow_id, version, layer, rule_id) do nothing`,
      [SYSTEM_OWNER, SYSTEM_WORKFLOW_ID, version, ref.layer, ref.ruleId, SYSTEM_OWNER, blockVersion],
    );
  }
}

async function nextBlockVersion(
  client: PoolClient,
  blockType: string,
  blockId: string,
  digest: string,
): Promise<{ version: number; insert: boolean }> {
  const latest = await client.query<BlockHead>(
    `select version, digest
     from blocks
     where owner = $1 and block_type = $2 and block_id = $3 and latest`,
    [SYSTEM_OWNER, blockType, blockId],
  );
  const head = latest.rows[0];
  if (head?.digest === digest) {
    return { version: Number(head.version), insert: false };
  }
  const next = await client.query<{ version: number | string }>(
    `select coalesce(max(version), 0) + 1 as version
     from blocks
     where owner = $1 and block_type = $2 and block_id = $3`,
    [SYSTEM_OWNER, blockType, blockId],
  );
  return { version: Number(next.rows[0]?.version ?? 1), insert: true };
}

function requiredVersion(versions: ReadonlyMap<string, number>, blockType: string, blockId: string): number {
  const version = versions.get(`${blockType}:${blockId}`);
  if (version === undefined) {
    throw new Error(`Missing ${blockType} block ${blockId}`);
  }
  return version;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("rollback");
  } catch {
    // The connection is released either way. The original error is the one to throw.
  }
}
