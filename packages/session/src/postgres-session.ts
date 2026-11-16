import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { eventSchema, type Event, type EventType, type Session } from "@caidlc/core";
import { sessionSchemaSql } from "./schema.js";

type EventRow = {
  session_id: string;
  seq: string | number;
  at: Date | string;
  type: string;
  payload: unknown;
};

export class PostgresSession implements Session {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(sessionSchemaSql);
  }

  async create(): Promise<string> {
    const id = randomUUID();
    await this.pool.query("insert into sessions (id) values ($1)", [id]);
    return id;
  }

  async emitEvent(sessionId: string, type: EventType, payload: unknown): Promise<Event> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const locked = await client.query("select id from sessions where id = $1 for update", [
        sessionId,
      ]);
      if (locked.rowCount === 0) {
        throw new Error(`Unknown session ${sessionId}`);
      }
      const inserted = await client.query<EventRow>(
        `insert into events (session_id, seq, type, payload)
         select $1, coalesce(max(seq), 0) + 1, $2, $3::jsonb
         from events
         where session_id = $1
         returning session_id, seq, at, type, payload`,
        [sessionId, type, JSON.stringify(payload)],
      );
      const row = inserted.rows[0];
      if (!row) {
        throw new Error(`Session ${sessionId} did not return an event`);
      }
      await client.query("commit");
      return toEvent(row);
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async getEvents(sessionId: string, afterSeq = 0): Promise<Event[]> {
    const result = await this.pool.query<EventRow>(
      `select session_id, seq, at, type, payload
       from events
       where session_id = $1 and seq > $2
       order by seq`,
      [sessionId, afterSeq],
    );
    return result.rows.map(toEvent);
  }
}

function toEvent(row: EventRow): Event {
  const seq = typeof row.seq === "number" ? row.seq : Number(row.seq);
  const at = row.at instanceof Date ? row.at.toISOString() : new Date(row.at).toISOString();
  return eventSchema.parse({
    sessionId: row.session_id,
    seq,
    at,
    type: row.type,
    payload: row.payload,
  });
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("rollback");
  } catch {
    // The connection is released either way. The original error is the one to throw.
  }
}
