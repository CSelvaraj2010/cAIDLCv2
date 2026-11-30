import { cliIdSchema } from "@caidlc/core";
import { PostgresDrafts } from "@caidlc/space";
import type { DocStore } from "./yjs.js";
import { Client, type Pool } from "pg";
import type { IntentNotice, NoticeSource, RowLoader } from "./server.js";

const CHANNEL = "caidlc_intent";

/** One dedicated LISTEN connection, reconnected after a drop. */
export async function listenForNotices(connectionString: string): Promise<NoticeSource & { close(): Promise<void> }> {
  const listeners = new Set<(notice: IntentNotice) => void>();
  let client: Client | undefined;
  let closed = false;

  const connect = async (): Promise<void> => {
    const next = new Client({ connectionString });
    next.on("notification", (message) => {
      if (message.channel !== CHANNEL || !message.payload) return;
      let notice: IntentNotice;
      try {
        notice = JSON.parse(message.payload) as IntentNotice;
      } catch {
        return;
      }
      if (typeof notice.executionId !== "string" || typeof notice.table !== "string") return;
      for (const listener of listeners) listener(notice);
    });
    next.on("error", () => undefined);
    next.on("end", () => {
      if (!closed) setTimeout(() => connect().catch(() => undefined), 1000);
    });
    await next.connect();
    await next.query(`listen ${CHANNEL}`);
    client = next;
  };
  await connect();

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async close() {
      closed = true;
      await client?.end().catch(() => undefined);
    },
  };
}

/** Loads the row a notice names. Output bodies are capped so one push stays small. */
export function postgresRowLoader(pool: Pool): RowLoader {
  return async (notice) => {
    const id = notice.executionId;
    if (notice.table === "executions") {
      const result = await pool.query("select id, status, scope_id from executions where id = $1", [id]);
      return result.rows[0];
    }
    if (notice.table === "execution_events" && notice.key) {
      const result = await pool.query(
        "select seq, at, type, payload from execution_events where execution_id = $1 and seq = $2",
        [id, notice.key],
      );
      return result.rows[0];
    }
    if (notice.table === "execution_outputs" && notice.key) {
      const result = await pool.query(
        "select seq, at, stage_instance_id, left(body, 65536) as body from execution_outputs where execution_id = $1 and seq = $2",
        [id, notice.key],
      );
      return result.rows[0];
    }
    if (notice.table === "execution_gates" && notice.key) {
      const result = await pool.query(
        "select gate_id, stage_instance_id, status, answer from execution_gates where execution_id = $1 and gate_id = $2",
        [id, notice.key],
      );
      return result.rows[0];
    }
    if (notice.table === "execution_stages" && notice.key) {
      const result = await pool.query(
        "select stage_instance_id, stage_id, status, attempt, updated_at from execution_stages where execution_id = $1 and stage_instance_id = $2",
        [id, notice.key],
      );
      return result.rows[0];
    }
    // Discussions: a marker only. Subscribers re-render from the server, which checks membership again,
    // so message text never travels on the notice path.
    if (notice.table === "discussion_messages" || notice.table === "discussion_threads") {
      return { discussion: true };
    }
    return undefined;
  };
}

const docSql = `
create table if not exists draft_doc_updates (
  seq bigserial primary key,
  draft_id uuid not null,
  update bytea not null,
  at timestamptz not null default now()
);
create index if not exists draft_doc_updates_draft on draft_doc_updates (draft_id, seq);
`;

/** Draft documents: Yjs updates in Postgres, seeded from and written back to the draft row. */
export async function postgresDocStore(pool: Pool): Promise<DocStore> {
  const drafts = new PostgresDrafts(pool);
  await drafts.migrate();
  await pool.query(docSql);
  return {
    async load(draftId) {
      const result = await pool.query<{ update: Buffer }>("select update from draft_doc_updates where draft_id = $1 order by seq", [draftId]);
      return result.rows.map((row) => new Uint8Array(row.update));
    },
    async append(draftId, update) {
      await pool.query("insert into draft_doc_updates (draft_id, update) values ($1, $2)", [draftId, Buffer.from(update)]);
    },
    async compact(draftId, merged) {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const max = await client.query<{ seq: string | null }>("select max(seq) as seq from draft_doc_updates where draft_id = $1", [draftId]);
        await client.query("delete from draft_doc_updates where draft_id = $1 and seq <= $2", [draftId, max.rows[0]?.seq ?? 0]);
        await client.query("insert into draft_doc_updates (draft_id, update) values ($1, $2)", [draftId, Buffer.from(merged)]);
        await client.query("commit");
      } catch (error) {
        await client.query("rollback").catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async seed(draftId) {
      const draft = await drafts.get(draftId).catch(() => undefined);
      if (!draft || draft.status !== "DRAFT") return undefined;
      return { text: draft.text, scopeId: draft.scopeId, depth: draft.depth, testStrategy: draft.testStrategy, skipStages: draft.skipStages, cli: draft.cli };
    },
    async writeBack(draftId, fields) {
      const level = (value: string | null) =>
        value === "Minimal" || value === "Standard" || value === "Comprehensive" ? value : null;
      await drafts.update(draftId, {
        text: fields.text.slice(0, 20_000),
        scopeId: fields.scopeId,
        depth: level(fields.depth),
        testStrategy: level(fields.testStrategy),
        skipStages: fields.skipStages,
        // Only a CLI this platform knows; anything else leaves the choice open (slice 39).
        cli: cliIdSchema.safeParse(fields.cli).success ? cliIdSchema.parse(fields.cli) : null,
      });
    },
  };
}
