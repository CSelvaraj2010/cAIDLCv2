import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  MAX_MESSAGE,
  MAX_RESOLUTION,
  QUORUM_AUTHOR,
  type AssistStatus,
  type DiscussionEvent,
  type DiscussionEventKind,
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

-- Slice 47: a resolution summary and accepted message; @quorum asks and Quorum's replies; the audit trail.
alter table discussion_threads add column if not exists resolution text;
alter table discussion_threads add column if not exists accepted_message_id uuid;
alter table discussion_messages add column if not exists assist_status text check (assist_status in ('pending', 'answered', 'failed'));
alter table discussion_messages add column if not exists assist_request_id uuid;
alter table discussion_messages add column if not exists assist_error text;
alter table discussion_messages add column if not exists assist_at timestamptz;
alter table discussion_messages add column if not exists answers uuid;

create table if not exists discussion_events (
  id bigserial primary key,
  thread_id uuid not null,
  execution_id text not null,
  kind text not null,
  by_id text not null,
  detail text,
  at timestamptz not null default now()
);
create index if not exists discussion_events_run on discussion_events (execution_id, id);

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
  resolution: string | null;
  accepted_message_id: string | null;
  messages: string;
  unread: string;
  last_at: Date | null;
};

const threadSelect = `
  select t.id, t.space_id, t.execution_id, t.anchor_kind, t.anchor_ref, t.title, t.status, t.created_by, t.created_at,
         t.resolved_by, t.resolved_at, t.resolution, t.accepted_message_id,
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
    resolution: row.resolution,
    acceptedMessageId: row.accepted_message_id,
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
      assist_status: AssistStatus | null;
      assist_request_id: string | null;
      assist_error: string | null;
      assist_at: Date | null;
      answers: string | null;
    }>(
      `select id, seq, thread_id, author_id, author_name, body, mentions, created_at, redacted_at, redacted_by,
              assist_status, assist_request_id, assist_error, assist_at, answers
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
        assist:
          row.assist_status && row.assist_request_id
            ? { status: row.assist_status, requestId: row.assist_request_id, error: row.assist_error, at: (row.assist_at ?? row.created_at).toISOString() }
            : null,
        answers: row.answers,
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
    ask?: boolean;
  }): Promise<Thread> {
    const anchor = threadAnchorSchema.parse(input.anchor);
    const id = randomUUID();
    await this.pool.query(
      `insert into discussion_threads (id, space_id, execution_id, anchor_kind, anchor_ref, title, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, input.spaceId, input.executionId, anchor.kind, anchor.ref, input.title.trim().slice(0, 200) || "Discussion", input.author.id],
    );
    await this.post({ threadId: id, author: input.author, body: input.body, mentions: input.mentions, ask: input.ask ?? false });
    const thread = await this.thread(id, input.author.id);
    if (!thread) throw new Error(`Thread ${id} was not stored`);
    return thread;
  }

  async post(input: {
    threadId: string;
    author: { id: string; name: string };
    body: string;
    mentions: readonly string[];
    ask?: boolean;
    answers?: string;
  }): Promise<Message> {
    const body = input.body.trim();
    if (!body) throw new Error("Write a message");
    if (body.length > MAX_MESSAGE) throw new Error(`Keep a message under ${MAX_MESSAGE} characters`);
    const thread = await this.pool.query<{ execution_id: string }>("select execution_id from discussion_threads where id = $1", [input.threadId]);
    const executionId = thread.rows[0]?.execution_id;
    if (!executionId) throw new Error("This thread does not exist");
    const id = randomUUID();
    const result = await this.pool.query<{ seq: string }>(
      `insert into discussion_messages (id, thread_id, execution_id, author_id, author_name, body, mentions, assist_status, assist_request_id, assist_at, answers)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::text, $9::uuid, case when $8::text is null then null else now() end, $10::uuid) returning seq`,
      [
        id,
        input.threadId,
        executionId,
        input.author.id,
        input.author.name.slice(0, 100),
        body,
        JSON.stringify([...new Set(input.mentions)]),
        input.ask ? "pending" : null,
        input.ask ? randomUUID() : null,
        input.answers ?? null,
      ],
    );
    if (input.ask) await this.audit(input.threadId, executionId, "quorum-asked", input.author.id, null);
    // Writing a message reads the thread up to it (Quorum reads nothing).
    if (input.author.id !== QUORUM_AUTHOR.id) await this.markRead(input.threadId, input.author.id, Number(result.rows[0]?.seq));
    const stored = (await this.messages(input.threadId)).find((message) => message.seq === Number(result.rows[0]?.seq));
    if (!stored) throw new Error(`Message ${id} was not stored`);
    return stored;
  }

  async setStatus(
    threadId: string,
    status: "OPEN" | "RESOLVED",
    by: string,
    resolution: { summary?: string | null; acceptedMessageId?: string | null } = {},
  ): Promise<void> {
    const summary = resolution.summary?.trim() || null;
    if (summary && summary.length > MAX_RESOLUTION) throw new Error(`Keep the summary under ${MAX_RESOLUTION} characters`);
    const accepted = resolution.acceptedMessageId || null;
    if (accepted) {
      const found = await this.pool.query(
        "select 1 from discussion_messages where id::text = $1 and thread_id = $2 and redacted_at is null",
        [accepted, threadId],
      );
      if (found.rowCount === 0) throw new Error("The accepted message is not in this thread");
    }
    const changed = await this.pool.query<{ execution_id: string }>(
      status === "RESOLVED"
        ? `update discussion_threads set status = 'RESOLVED', resolved_by = $2, resolved_at = now(), resolution = $3, accepted_message_id = $4::uuid
           where id = $1 returning execution_id`
        : `update discussion_threads set status = 'OPEN', resolved_by = null, resolved_at = null, resolution = null, accepted_message_id = null
           where id = $1 and status = 'RESOLVED' and $2::text is not null returning execution_id`,
      status === "RESOLVED" ? [threadId, by, summary, accepted] : [threadId, by],
    );
    const executionId = changed.rows[0]?.execution_id;
    if (!executionId) return;
    const detail =
      status === "RESOLVED"
        ? [summary ? "with a summary" : "without a summary", accepted ? "and an accepted message" : null].filter(Boolean).join(" ")
        : null;
    await this.audit(threadId, executionId, status === "RESOLVED" ? "resolved" : "reopened", by, detail);
  }

  async redact(messageId: string, by: string): Promise<void> {
    // The words are removed, not hidden: a redacted body is gone from the record. An accepted message stops being one.
    const redacted = await this.pool.query<{ thread_id: string; execution_id: string; seq: string }>(
      `update discussion_messages set body = '', mentions = '[]'::jsonb, redacted_at = now(), redacted_by = $2
       where id = $1 and redacted_at is null returning thread_id, execution_id, seq`,
      [messageId, by],
    );
    const row = redacted.rows[0];
    if (!row) return;
    await this.pool.query("update discussion_threads set accepted_message_id = null where id = $1 and accepted_message_id = $2", [row.thread_id, messageId]);
    await this.audit(row.thread_id, row.execution_id, "redacted", by, `message ${row.seq}`);
  }

  async markRead(threadId: string, viewer: string, upTo?: number): Promise<void> {
    await this.pool.query(
      `insert into discussion_reads (thread_id, member_id, last_seq)
       select $1, $2, coalesce(max(seq), 0) from discussion_messages where thread_id = $1 and ($3::bigint is null or seq <= $3::bigint)
       on conflict (thread_id, member_id) do update set last_seq = greatest(discussion_reads.last_seq, excluded.last_seq)`,
      [threadId, viewer, upTo ?? null],
    );
  }

  async lastRead(threadId: string, viewer: string): Promise<number> {
    const result = await this.pool.query<{ last_seq: string }>(
      "select last_seq from discussion_reads where thread_id = $1 and member_id = $2",
      [threadId, viewer],
    );
    return Number(result.rows[0]?.last_seq ?? 0);
  }

  async setAssist(messageId: string, status: AssistStatus, error: string | null = null): Promise<void> {
    const changed = await this.pool.query<{ thread_id: string; execution_id: string }>(
      `update discussion_messages set assist_status = $2::text, assist_error = $3, assist_at = case when $2::text = 'pending' then now() else assist_at end
       where id = $1 and assist_request_id is not null returning thread_id, execution_id`,
      [messageId, status, error ? error.slice(0, 500) : null],
    );
    const row = changed.rows[0];
    if (!row || status === "pending") return;
    await this.audit(
      row.thread_id,
      row.execution_id,
      status === "answered" ? "quorum-answered" : "quorum-failed",
      QUORUM_AUTHOR.id,
      status === "failed" ? (error?.slice(0, 200) ?? null) : null,
    );
  }

  async events(executionId: string): Promise<DiscussionEvent[]> {
    const result = await this.pool.query<{ at: Date; kind: DiscussionEventKind; thread_id: string; title: string | null; by_id: string; detail: string | null }>(
      `select e.at, e.kind, e.thread_id, t.title, e.by_id, e.detail
       from discussion_events e left join discussion_threads t on t.id = e.thread_id
       where e.execution_id = $1 order by e.id`,
      [executionId],
    );
    return result.rows.map((row) => ({
      at: row.at.toISOString(),
      kind: row.kind,
      threadId: row.thread_id,
      threadTitle: row.title ?? "Discussion",
      by: row.by_id,
      detail: row.detail,
    }));
  }

  private async audit(threadId: string, executionId: string, kind: DiscussionEventKind, by: string, detail: string | null): Promise<void> {
    await this.pool.query("insert into discussion_events (thread_id, execution_id, kind, by_id, detail) values ($1, $2, $3, $4, $5)", [
      threadId,
      executionId,
      kind,
      by,
      detail,
    ]);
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
