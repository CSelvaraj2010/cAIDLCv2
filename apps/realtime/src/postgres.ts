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
    return undefined;
  };
}
