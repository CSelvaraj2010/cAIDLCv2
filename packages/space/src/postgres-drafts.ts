import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { uniqueAttachmentName } from "./attachments.js";
import { attachmentsSchema, draftSchema, draftUpdateSchema, type Draft, type DraftStore, type DraftUpdate, type IntentTracker, type Attachment } from "@caidlc/core";

const draftSql = `
create table if not exists intent_drafts (
  id uuid primary key,
  space_id uuid not null references spaces (id),
  text text not null default '',
  scope_id text,
  depth text check (depth in ('Minimal', 'Standard', 'Comprehensive')),
  test_strategy text check (test_strategy in ('Minimal', 'Standard', 'Comprehensive')),
  skip_stages jsonb not null default '[]'::jsonb,
  attachments jsonb not null default '[]'::jsonb,
  status text not null default 'DRAFT' check (status in ('DRAFT', 'STARTED', 'DISCARDED')),
  run_id text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists intent_drafts_space on intent_drafts (space_id, status, updated_at desc);
`;

type Row = {
  id: string;
  space_id: string;
  text: string;
  scope_id: string | null;
  depth: string | null;
  test_strategy: string | null;
  skip_stages: unknown;
  attachments: unknown;
  status: string;
  run_id: string | null;
  created_by: string | null;
  updated_at: Date;
  tracker: unknown;
  cli: string | null;
  repositories: unknown;
  tracker_files: unknown;
};

/** A draft nobody typed in, scoped, attached to, or seeded from a tracker. */
const UNTOUCHED =
  "btrim(text) = '' and scope_id is null and attachments = '[]'::jsonb and skip_stages = '[]'::jsonb and tracker is null and depth is null and test_strategy is null and cli is null and repositories = '[]'::jsonb";

const columns = "id, space_id, text, scope_id, depth, test_strategy, skip_stages, attachments, status, run_id, created_by, updated_at, tracker, cli, repositories, tracker_files";

/** Draft intents (ADR 0002): what members compose before a run starts. */
export class PostgresDrafts implements DraftStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(draftSql);
    // Slice 27: the tracker issue a draft was accepted from.
    await this.pool.query("alter table intent_drafts add column if not exists tracker jsonb");
    // Slice 39: the agent CLI chosen in Compose.
    await this.pool.query("alter table intent_drafts add column if not exists cli text");
    // Slice 41: per-repository base branch and directories.
    await this.pool.query("alter table intent_drafts add column if not exists repositories jsonb not null default '[]'::jsonb");
    // Slice 44: what became of each file on the source issue.
    await this.pool.query("alter table intent_drafts add column if not exists tracker_files jsonb not null default '[]'::jsonb");
  }

  async create(
    spaceId: string,
    createdBy: string | null,
    seed?: { text: string; tracker: IntentTracker | null; attachments?: readonly Attachment[]; trackerFiles?: readonly { title: string; result: string }[] },
  ): Promise<Draft> {
    const id = randomUUID();
    await this.pool.query(
      "insert into intent_drafts (id, space_id, created_by, text, tracker, attachments, tracker_files) values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb)",
      [id, spaceId, createdBy, seed?.text ?? "", seed?.tracker ? JSON.stringify(seed.tracker) : null, JSON.stringify(seed?.attachments ?? []), JSON.stringify(seed?.trackerFiles ?? [])],
    );
    const draft = await this.get(id);
    if (!draft) throw new Error(`Draft ${id} was not stored`);
    return draft;
  }

  async get(id: string): Promise<Draft | undefined> {
    const result = await this.pool.query<Row>(`select ${columns} from intent_drafts where id = $1`, [id]);
    const row = result.rows[0];
    return row ? toDraft(row) : undefined;
  }

  async list(spaceId: string): Promise<Draft[]> {
    // Clicking New intent and leaving made a draft nobody typed in; the board does not keep those (slice 37).
    await this.pool.query(
      `update intent_drafts set status = 'DISCARDED', updated_at = now()
        where space_id = $1 and status = 'DRAFT' and ${UNTOUCHED} and updated_at < now() - interval '1 hour'`,
      [spaceId],
    );
    const result = await this.pool.query<Row>(
      `select ${columns} from intent_drafts where space_id = $1 and status = 'DRAFT' order by updated_at desc`,
      [spaceId],
    );
    return result.rows.map(toDraft);
  }

  async update(id: string, change: DraftUpdate): Promise<Draft> {
    const parsed = draftUpdateSchema.parse(change);
    const current = await this.get(id);
    if (!current) throw new Error(`Draft ${id} does not exist`);
    if (current.status !== "DRAFT") throw new Error("A started or discarded draft cannot change");
    const next = draftSchema.parse({ ...current, ...parsed });
    await this.pool.query(
      `update intent_drafts set text = $2, scope_id = $3, depth = $4, test_strategy = $5, skip_stages = $6::jsonb,
         attachments = $7::jsonb, cli = $8, repositories = $9::jsonb, tracker = $10::jsonb, tracker_files = $11::jsonb, updated_at = now()
       where id = $1 and status = 'DRAFT'`,
      [id, next.text, next.scopeId, next.depth, next.testStrategy, JSON.stringify(next.skipStages), JSON.stringify(next.attachments), next.cli, JSON.stringify(next.repositories), next.tracker ? JSON.stringify(next.tracker) : null, JSON.stringify(next.trackerFiles)],
    );
    const saved = await this.get(id);
    if (!saved) throw new Error(`Draft ${id} does not exist`);
    return saved;
  }

  /**
   * Adds attachments to a draft under the row's lock (slice 45), so two members uploading at once both land. A name
   * already taken gets a number in front. Past the limits (50 files, 25 MB) nothing is added and the reason is thrown.
   */
  async addAttachments(id: string, items: readonly Attachment[]): Promise<{ draft: Draft; added: string[] }> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const locked = await client.query<{ attachments: unknown; status: string }>("select attachments, status from intent_drafts where id = $1 for update", [id]);
      const row = locked.rows[0];
      if (!row) throw new Error(`Draft ${id} does not exist`);
      if (row.status !== "DRAFT") throw new Error("A started or discarded draft cannot change");
      const current = attachmentsSchema.parse(row.attachments);
      const taken = new Set(current.map((item) => item.name));
      const added: Attachment[] = [];
      for (const item of items) {
        const name = uniqueAttachmentName(item.name, taken);
        taken.add(name);
        added.push({ ...item, name });
      }
      const checked = attachmentsSchema.safeParse([...current, ...added]);
      if (!checked.success) throw new Error(checked.error.issues[0]?.message ?? "These attachments are past the limits");
      await client.query("update intent_drafts set attachments = $2::jsonb, updated_at = now() where id = $1", [id, JSON.stringify(checked.data)]);
      await client.query("commit");
      const draft = await this.get(id);
      if (!draft) throw new Error(`Draft ${id} does not exist`);
      return { draft, added: added.map((item) => item.name) };
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async markStarted(id: string, runId: string): Promise<void> {
    const result = await this.pool.query(
      "update intent_drafts set status = 'STARTED', run_id = $2, updated_at = now() where id = $1 and status = 'DRAFT'",
      [id, runId],
    );
    if (result.rowCount !== 1) throw new Error("This draft has already started or was discarded");
  }

  async emptyDraftOf(spaceId: string, createdBy: string): Promise<Draft | undefined> {
    const result = await this.pool.query<Row>(
      `select ${columns} from intent_drafts
        where space_id = $1 and created_by = $2 and status = 'DRAFT' and ${UNTOUCHED}
        order by updated_at desc limit 1`,
      [spaceId, createdBy],
    );
    const row = result.rows[0];
    return row ? toDraft(row) : undefined;
  }

  async discard(id: string): Promise<void> {
    await this.pool.query("update intent_drafts set status = 'DISCARDED', updated_at = now() where id = $1 and status = 'DRAFT'", [id]);
  }
}

function toDraft(row: Row): Draft {
  return draftSchema.parse({
    id: row.id,
    spaceId: row.space_id,
    text: row.text,
    scopeId: row.scope_id,
    depth: row.depth,
    testStrategy: row.test_strategy,
    skipStages: row.skip_stages,
    attachments: row.attachments,
    status: row.status,
    runId: row.run_id,
    createdBy: row.created_by,
    updatedAt: row.updated_at.toISOString(),
    cli: row.cli,
    repositories: row.repositories ?? [],
    trackerFiles: row.tracker_files ?? [],
    tracker: row.tracker ?? null,
  });
}
