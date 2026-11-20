import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { notificationSchema, type Notification, type NotificationInput, type NotificationStore } from "@caidlc/core";

const notificationSql = `
create table if not exists notifications (
  id uuid primary key,
  person_id text not null,
  space_id uuid,
  run_id text,
  kind text not null,
  title text not null,
  body text not null default '',
  href text not null,
  dedupe text not null,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (person_id, dedupe)
);
create index if not exists notifications_person on notifications (person_id, created_at desc);
`;

type Row = {
  id: string;
  person_id: string;
  space_id: string | null;
  run_id: string | null;
  kind: string;
  title: string;
  body: string;
  href: string;
  created_at: Date;
  read_at: Date | null;
};

function toNotification(row: Row): Notification {
  return notificationSchema.parse({
    id: row.id,
    personId: row.person_id,
    spaceId: row.space_id,
    runId: row.run_id,
    kind: row.kind,
    title: row.title,
    body: row.body,
    href: row.href,
    createdAt: row.created_at.toISOString(),
    readAt: row.read_at?.toISOString() ?? null,
  });
}

const columns = "id, person_id, space_id, run_id, kind, title, body, href, created_at, read_at";

/** A person's notifications. One per (person, key), so retries and replays never repeat one. */
export class PostgresNotifications implements NotificationStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(notificationSql);
  }

  async notify(input: NotificationInput): Promise<void> {
    await this.pool.query(
      `insert into notifications (id, person_id, space_id, run_id, kind, title, body, href, dedupe)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (person_id, dedupe) do nothing`,
      [
        randomUUID(),
        input.personId,
        input.spaceId,
        input.runId,
        input.kind,
        input.title.slice(0, 200),
        (input.body ?? "").slice(0, 500),
        input.href,
        input.key,
      ],
    );
  }

  async list(personId: string, limit = 100): Promise<Notification[]> {
    const result = await this.pool.query<Row>(
      `select ${columns} from notifications where person_id = $1 order by created_at desc limit $2`,
      [personId, limit],
    );
    return result.rows.map(toNotification);
  }

  async unread(personId: string): Promise<number> {
    const result = await this.pool.query<{ count: string }>(
      "select count(*) as count from notifications where person_id = $1 and read_at is null",
      [personId],
    );
    return Number(result.rows[0]?.count ?? 0);
  }

  async markRead(personId: string, id: string): Promise<Notification | undefined> {
    const result = await this.pool.query<Row>(
      `update notifications set read_at = coalesce(read_at, now()) where id = $1 and person_id = $2 returning ${columns}`,
      [id, personId],
    );
    const row = result.rows[0];
    return row ? toNotification(row) : undefined;
  }

  async markAllRead(personId: string): Promise<void> {
    await this.pool.query("update notifications set read_at = now() where person_id = $1 and read_at is null", [personId]);
  }
}
