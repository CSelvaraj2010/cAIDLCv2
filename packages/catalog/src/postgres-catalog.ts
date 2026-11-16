import { Buffer } from "node:buffer";
import type { Pool, PoolClient } from "pg";
import {
  bodyDigest,
  SYSTEM_WORKFLOW_ID,
  blockListingSchema,
  blockRefSchema,
  catalogOwnerSchema,
  systemBaselineSchema,
  workflowCompositionSchema,
  workflowPinSchema,
  workflowVersionSchema,
  type BlockListing,
  type BlockRef,
  type Catalog,
  type BaselineBlock,
  type CatalogOwner,
  type RuleRef,
  type SystemBaseline,
  type WorkflowComposition,
  type WorkflowPin,
  type WorkflowVersion,
} from "@caidlc/core";
import { catalogSchemaSql } from "./schema.js";

const SEED_LOCK = 81421001;
const SYSTEM_OWNER = "SYSTEM";

type WorkflowRow = {
  owner: string;
  workflow_id: string;
  version: number | string;
  latest: boolean;
  repository: string;
  commit: string;
  source_digest: string;
};

type BlockHead = {
  version: number | string;
  digest: string;
};

export class PostgresCatalog implements Catalog {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(catalogSchemaSql);
  }

  async seedSystemBaseline(baseline: SystemBaseline): Promise<WorkflowPin> {
    const parsed = systemBaselineSchema.parse(baseline);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query("select pg_advisory_xact_lock($1)", [SEED_LOCK]);
      const existing = await client.query<WorkflowRow>(
        `select owner, workflow_id, version, latest, repository, commit, source_digest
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
      `select owner, workflow_id, version, latest, repository, commit, source_digest
       from workflows
       where owner = $1 and workflow_id = $2 and version = $3`,
      [parsed.owner, parsed.workflowId, parsed.version],
    );
    const row = result.rows[0];
    if (!row) {
      return undefined;
    }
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

  async getComposition(pin: WorkflowPin): Promise<WorkflowComposition | undefined> {
    const parsed = workflowPinSchema.parse(pin);
    const header = await this.getWorkflow(parsed);
    if (!header) {
      return undefined;
    }
    const phases = await this.pool.query<{ phase_id: string; position: number | string }>(
      `select phase_id, position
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
