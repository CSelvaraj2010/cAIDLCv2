import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  MAX_MESSAGE,
  messageSchema,
  threadAnchorSchema,
  threadSchema,
  type DiscussionStore,
  type Message,
  type Thread,
  type ThreadAnchor,
} from "@caidlc/core";

const discussionSql = `
create table if not exists discussion_threads (
  id uuid primary key,
  space_id uuid not null references spaces (id),
  execution_id text not null,
  anchor_kind text not null check (anchor_kind in ('intent', 'artifact', 'stage', 'question')),
  anchor_ref text,
  title text not null,
  status text not null default 'OPEN' check (status in ('OPEN', 'RESOLVED')),
  created_by text not null,
  created_at timestamptz not null default now(),
  resolved_by text,
  resolved_at timestamptz
);
create index if not exists discussion_threads_run on discussion_threads (execution_id, created_at);

create table if not exists discussion_messages (
  seq bigserial primary key,
  id uuid not null unique,
  thread_id uuid not null references discussion_threads (id),
  execution_id text not null,
  author_id text not null,
  author_name text not null,
  body text not null,
  mentions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  redacted_at timestamptz,
  redacted_by text
);
create index if not exists discussion_messages_thread on discussion_messages (thread_id, seq);

create table if not exists discussion_reads (
  thread_id uuid not null references discussion_threads (id),
  member_id text not null,
  last_seq bigint not null,
  primary key (thread_id, member_id)
);

-- New messages and thread changes reach a run's live channel through the slice 5 notice trigger.
do $do$
begin
  if exists (select 1 from pg_proc where proname = 'caidlc_notify_intent') then
    create or replace trigger caidlc_notify_discussion_messages after insert or update on discussion_messages
      for each row execute function caidlc_notify_intent();
    create or replace trigger caidlc_notify_discussion_threads after insert or update on discussion_threads
      for each row execute function caidlc_notify_intent();
  end if;
end
$do$;
`;

type ThreadRow = {
  id: string;
  space_id: string;
  execution_id: string;
  anchor_kind: string;
  anchor_ref: string | null;
  title: string;
  status: string;
  created_by: string;
  created_at: Date;
  resolved_by: string | null;
  resolved_at: Date | null;
  messages: string;
  unread: string;
  last_at: Date | null;
};

const threadSelect = `
  select t.id, t.space_id, t.execution_id, t.anchor_kind, t.anchor_ref, t.title, t.status, t.created_by, t.created_at,
         t.resolved_by, t.resolved_at,
         (select count(*) from discussion_messages m where m.thread_id = t.id) as messages,
         (select count(*) from discussion_messages m
           where m.thread_id = t.id and m.author_id <> $2 and m.redacted_at is null
             and m.seq > coalesce((select r.last_seq from discussion_reads r where r.thread_id = t.id and r.member_id = $2), 0)) as unread,
         (select max(m.created_at) from discussion_messages m where m.thread_id = t.id) as last_at
  from discussion_threads t`;

function toThread(row: ThreadRow): Thread {
  return threadSchema.parse({
    id: row.id,
    spaceId: row.space_id,
    executionId: row.execution_id,
    anchor: { kind: row.anchor_kind, ref: row.anchor_ref },
    title: row.title,
    status: row.status,
    createdBy: row.created_by,
    createdAt: row.created_at.toISOString(),
    resolvedBy: row.resolved_by,
    resolvedAt: row.resolved_at?.toISOString() ?? null,
    messages: Number(row.messages),
    unread: Number(row.unread),
    lastAt: (row.last_at ?? row.created_at).toISOString(),
  });
}

/** Discussions on a run (ADR 0002). Postgres is the record; the orchestrator does not read it. */
export class PostgresDiscussions implements DiscussionStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(discussionSql);
  }

  async threads(executionId: string, viewer: string, filter: { status?: "OPEN" | "RESOLVED"; q?: string } = {}): Promise<Thread[]> {
    const params: unknown[] = [executionId, viewer];
    const where = ["t.execution_id = $1"];
    if (filter.status) {
      params.push(filter.status);
      where.push(`t.status = $${params.length}`);
    }
    const q = filter.q?.trim();
    if (q) {
      params.push(`%${q.replace(/[\\%_]/g, (char) => `\\${char}`)}%`);
      const at = params.length;
      where.push(
        `(t.title ilike $${at} or exists (select 1 from discussion_messages m where m.thread_id = t.id and m.redacted_at is null and m.body ilike $${at}))`,
      );
    }
    const result = await this.pool.query<ThreadRow>(`${threadSelect} where ${where.join(" and ")} order by last_at desc nulls last`, params);
    return result.rows.map(toThread);
  }

  async thread(id: string, viewer: string): Promise<Thread | undefined> {
    const result = await this.pool.query<ThreadRow>(`${threadSelect} where t.id = $1`, [id, viewer]);
    const row = result.rows[0];
    return row ? toThread(row) : undefined;
  }

  async messages(threadId: string): Promise<Message[]> {
    const result = await this.pool.query<{
      id: string;
      seq: string;
      thread_id: string;
      author_id: string;
      author_name: string;
      body: string;
      mentions: string[];
      created_at: Date;
      redacted_at: Date | null;
      redacted_by: string | null;
    }>(
      `select id, seq, thread_id, author_id, author_name, body, mentions, created_at, redacted_at, redacted_by
       from discussion_messages where thread_id = $1 order by seq`,
      [threadId],
    );
    return result.rows.map((row) =>
      messageSchema.parse({
        id: row.id,
        seq: Number(row.seq),
        threadId: row.thread_id,
        authorId: row.author_id,
        authorName: row.author_name,
        body: row.body,
        mentions: row.mentions,
        createdAt: row.created_at.toISOString(),
        redactedAt: row.redacted_at?.toISOString() ?? null,
        redactedBy: row.redacted_by,
      }),
    );
  }

  async open(input: {
    spaceId: string;
    executionId: string;
    anchor: ThreadAnchor;
    title: string;
    author: { id: string; name: string };
    body: string;
    mentions: readonly string[];
  }): Promise<Thread> {
    const anchor = threadAnchorSchema.parse(input.anchor);
    const id = randomUUID();
    await this.pool.query(
      `insert into discussion_threads (id, space_id, execution_id, anchor_kind, anchor_ref, title, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, input.spaceId, input.executionId, anchor.kind, anchor.ref, input.title.trim().slice(0, 200) || "Discussion", input.author.id],
    );
    await this.post({ threadId: id, author: input.author, body: input.body, mentions: input.mentions });
    const thread = await this.thread(id, input.author.id);
    if (!thread) throw new Error(`Thread ${id} was not stored`);
    return thread;
  }

  async post(input: { threadId: string; author: { id: string; name: string }; body: string; mentions: readonly string[] }): Promise<Message> {
    const body = input.body.trim();
    if (!body) throw new Error("Write a message");
    if (body.length > MAX_MESSAGE) throw new Error(`Keep a message under ${MAX_MESSAGE} characters`);
    const thread = await this.pool.query<{ execution_id: string }>("select execution_id from discussion_threads where id = $1", [input.threadId]);
    const executionId = thread.rows[0]?.execution_id;
    if (!executionId) throw new Error("This thread does not exist");
    const id = randomUUID();
    const result = await this.pool.query<{ seq: string }>(
      `insert into discussion_messages (id, thread_id, execution_id, author_id, author_name, body, mentions)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb) returning seq`,
      [id, input.threadId, executionId, input.author.id, input.author.name.slice(0, 100), body, JSON.stringify([...new Set(input.mentions)])],
    );
    // Writing a message reads the thread up to it.
    await this.markRead(input.threadId, input.author.id);
    const stored = (await this.messages(input.threadId)).find((message) => message.seq === Number(result.rows[0]?.seq));
    if (!stored) throw new Error(`Message ${id} was not stored`);
    return stored;
  }

  async setStatus(threadId: string, status: "OPEN" | "RESOLVED", by: string): Promise<void> {
    await this.pool.query(
      status === "RESOLVED"
        ? "update discussion_threads set status = 'RESOLVED', resolved_by = $2, resolved_at = now() where id = $1"
        : "update discussion_threads set status = 'OPEN', resolved_by = null, resolved_at = null where id = $1 and $2::text is not null",
      [threadId, by],
    );
  }

  async redact(messageId: string, by: string): Promise<void> {
    // The words are removed, not hidden: a redacted body is gone from the record.
    await this.pool.query(
      "update discussion_messages set body = '', mentions = '[]'::jsonb, redacted_at = now(), redacted_by = $2 where id = $1 and redacted_at is null",
      [messageId, by],
    );
  }

  async markRead(threadId: string, viewer: string): Promise<void> {
    await this.pool.query(
      `insert into discussion_reads (thread_id, member_id, last_seq)
       select $1, $2, coalesce(max(seq), 0) from discussion_messages where thread_id = $1
       on conflict (thread_id, member_id) do update set last_seq = greatest(discussion_reads.last_seq, excluded.last_seq)`,
      [threadId, viewer],
    );
  }

  async unread(executionId: string, viewer: string): Promise<number> {
    const result = await this.pool.query<{ unread: string }>(
      `select count(*) as unread from discussion_messages m
       where m.execution_id = $1 and m.author_id <> $2 and m.redacted_at is null
         and m.seq > coalesce((select r.last_seq from discussion_reads r where r.thread_id = m.thread_id and r.member_id = $2), 0)`,
      [executionId, viewer],
    );
    return Number(result.rows[0]?.unread ?? 0);
  }
}
