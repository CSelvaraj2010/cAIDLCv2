import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { signScopeToken } from "@caidlc/core";
import { Pool } from "pg";
import { WebSocket } from "ws";
import { listenForNotices, postgresRowLoader } from "./postgres.js";
import { createRealtimeServer, type IntentNotice } from "./server.js";

const secret = "r".repeat(40);
const listeners = new Set<(notice: IntentNotice) => void>();
const emit = (notice: IntentNotice) => {
  for (const listener of listeners) listener(notice);
};

let clock = Date.now();
const server = createRealtimeServer({
  secret,
  now: () => clock,
  source: { subscribe: (listener) => (listeners.add(listener), () => listeners.delete(listener)) },
  loadRow: async (notice) => (notice.key === "missing" ? undefined : { loaded: notice.key, table: notice.table }),
});
let base = "";

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

/** Opens a socket and collects every message it receives. */
function open(
  token: string,
): Promise<{ socket: WebSocket; messages: Record<string, unknown>[]; presence: Record<string, unknown>[]; closed: Promise<number> }> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(`${base}/ws?token=${encodeURIComponent(token)}`);
    const messages: Record<string, unknown>[] = [];
    const presence: Record<string, unknown>[] = [];
    const closed = new Promise<number>((done) => socket.on("close", (code) => done(code)));
    socket.on("message", (data) => {
      const message = JSON.parse(String(data)) as Record<string, unknown>;
      // Viewer lists are checked in their own test.
      (message.type === "presence" ? presence : messages).push(message);
    });
    socket.on("open", () => resolve({ socket, messages, presence, closed }));
    socket.on("unexpected-response", (_request, response) => reject(new Error(`HTTP ${response.statusCode}`)));
    socket.on("error", () => undefined);
  });
}

const until = async (check: () => boolean, ms = 2000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

test("a subscriber gets only its own intent's changes, with the loaded row", async () => {
  const a = await open(signScopeToken({ sub: "operator", channel: "intent:run_a", now: clock }, secret));
  const b = await open(signScopeToken({ sub: "operator", channel: "intent:run_b", now: clock }, secret));
  await until(() => a.messages.length === 1 && b.messages.length === 1);
  assert.equal(a.messages[0]?.type, "subscribed");

  emit({ table: "execution_events", op: "INSERT", executionId: "run_a", key: "7" });
  emit({ table: "execution_events", op: "INSERT", executionId: "run_a", key: "missing" });
  emit({ table: "pg_shadow", op: "INSERT", executionId: "run_a", key: "1" });
  await until(() => a.messages.length === 2);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(a.messages[1], {
    type: "change",
    channel: "intent:run_a",
    table: "execution_events",
    op: "INSERT",
    key: "7",
    row: { loaded: "7", table: "execution_events" },
  });
  assert.equal(a.messages.length, 2, "a row that cannot be loaded, or another table, sends nothing");
  assert.equal(b.messages.length, 1, "another intent's subscriber hears nothing");
  a.socket.close();
  b.socket.close();
});

test("a missing, forged, or expired token is refused before the upgrade", async () => {
  await assert.rejects(open(""), /401/);
  await assert.rejects(open(signScopeToken({ sub: "x", channel: "intent:run_a", now: clock }, "q".repeat(40))), /401/);
  await assert.rejects(open(signScopeToken({ sub: "x", channel: "intent:run_a", now: clock - 700_000 }, secret)), /401/);
});

test("a refresh extends the grant for the same channel only; a lapsed grant closes with 4001", async () => {
  const start = clock;
  const client = await open(signScopeToken({ sub: "operator", channel: "intent:run_a", ttlSeconds: 1, now: start }, secret));
  client.socket.send(JSON.stringify({ type: "refresh", token: signScopeToken({ sub: "operator", channel: "intent:run_b", now: start }, secret) }));
  await until(() => client.messages.some((message) => message.type === "refresh-refused"));
  assert.equal(await client.closed, 4001);
});

/** Trigger, LISTEN, loader, and push against the real database. Changes no data. Skipped without DATABASE_URL. */
function databaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    const line = readFileSync(new URL("../../../.env", import.meta.url), "utf8")
      .split(/\r?\n/)
      .find((entry) => entry.startsWith("DATABASE_URL="));
    return line?.slice("DATABASE_URL=".length);
  } catch {
    return undefined;
  }
}

test("a status write on a real execution reaches its subscriber through the trigger", { skip: !databaseUrl() }, async () => {
  const url = databaseUrl() as string;
  const pool = new Pool({ connectionString: url, max: 2 });
  const { PostgresExecution } = await import("@caidlc/execution");
  await new PostgresExecution(pool).migrate();
  const existing = await pool.query<{ id: string; status: string }>("select id, status from executions order by started_at desc limit 1");
  const run = existing.rows[0];
  if (!run) {
    await pool.end();
    return;
  }
  const source = await listenForNotices(url);
  const live = createRealtimeServer({ secret, source, loadRow: postgresRowLoader(pool) });
  await new Promise<void>((resolve) => live.listen(0, "127.0.0.1", () => resolve()));
  try {
    const port = (live.address() as AddressInfo).port;
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(signScopeToken({ sub: "operator", channel: `intent:${run.id}` }, secret))}`,
    );
    const messages: Record<string, unknown>[] = [];
    socket.on("message", (data) => messages.push(JSON.parse(String(data)) as Record<string, unknown>));
    await new Promise<void>((resolve) => socket.on("open", () => resolve()));
    await pool.query("update executions set status = status where id = $1", [run.id]);
    await until(() => messages.some((message) => message.type === "change"), 5000);
    const change = messages.find((message) => message.type === "change");
    assert.equal(change?.table, "executions");
    assert.deepEqual((change?.row as { id: string; status: string }).id, run.id);
    assert.equal((change?.row as { status: string }).status, run.status);
    socket.close();
  } finally {
    await new Promise<void>((resolve) => live.close(() => resolve()));
    await source.close();
    await pool.end();
  }
});

test("everyone on an intent channel sees who is viewing it, one entry per member", async () => {
  const a = await open(signScopeToken({ sub: "m1", name: "Ada", channel: "intent:run_p", now: clock }, secret));
  await until(() => a.presence.length === 1);
  const b = await open(signScopeToken({ sub: "m2", name: "Bo", channel: "intent:run_p", now: clock }, secret));
  const twice = await open(signScopeToken({ sub: "m2", name: "Bo", channel: "intent:run_p", now: clock }, secret));
  await until(() => a.presence.length === 3);
  assert.deepEqual(a.presence.at(-1)?.viewers, [
    { sub: "m1", name: "Ada" },
    { sub: "m2", name: "Bo" },
  ]);
  b.socket.close();
  twice.socket.close();
  await until(() => (a.presence.at(-1)?.viewers as unknown[]).length === 1);
  a.socket.close();
});

test("discussions on a real run: unread per member, mentions, search, resolve, redaction, and a live marker", { skip: !databaseUrl() }, async () => {
  const url = databaseUrl() as string;
  const pool = new Pool({ connectionString: url, max: 2 });
  const { PostgresExecution } = await import("@caidlc/execution");
  const { PostgresDiscussions, PostgresSpace } = await import("@caidlc/space");
  await new PostgresExecution(pool).migrate();
  await new PostgresSpace(pool).migrate();
  const store = new PostgresDiscussions(pool);
  await store.migrate();
  const existing = await pool.query<{ id: string; space_id: string | null }>(
    "select id, space_id from executions where space_id is not null order by started_at desc limit 1",
  );
  const run = existing.rows[0];
  if (!run?.space_id) {
    await pool.end();
    return;
  }
  const source = await listenForNotices(url);
  const live = createRealtimeServer({ secret, source, loadRow: postgresRowLoader(pool) });
  await new Promise<void>((resolve) => live.listen(0, "127.0.0.1", () => resolve()));
  let threadId: string | undefined;
  try {
    const port = (live.address() as AddressInfo).port;
    const socket = new WebSocket(
      `ws://127.0.0.1:${port}/ws?token=${encodeURIComponent(signScopeToken({ sub: "bo", channel: `intent:${run.id}` }, secret))}`,
    );
    const messages: Record<string, unknown>[] = [];
    socket.on("message", (data) => messages.push(JSON.parse(String(data)) as Record<string, unknown>));
    await new Promise<void>((resolve) => socket.on("open", () => resolve()));

    const before = await store.unread(run.id, "bo");
    const thread = await store.open({
      spaceId: run.space_id,
      executionId: run.id,
      anchor: { kind: "artifact", ref: "requirements-analysis" },
      title: "Is FR-2 testable?",
      author: { id: "ada", name: "Ada" },
      body: "@bo can you check the acceptance criterion zebrafish?",
      mentions: ["bo"],
    });
    threadId = thread.id;
    // The insert reaches the run's channel as a marker, not the message text.
    await until(() => messages.some((message) => message.type === "change" && message.table === "discussion_messages"), 5000);
    const marker = messages.find((message) => message.table === "discussion_messages");
    assert.deepEqual(marker?.row, { discussion: true });

    assert.equal((await store.thread(thread.id, "ada"))?.unread, 0);
    assert.equal((await store.thread(thread.id, "bo"))?.unread, 1);
    assert.equal(await store.unread(run.id, "bo"), before + 1);
    assert.deepEqual((await store.messages(thread.id))[0]?.mentions, ["bo"]);
    assert.deepEqual((await store.threads(run.id, "bo", { q: "zebrafish" })).map((item) => item.id), [thread.id]);

    await store.markRead(thread.id, "bo");
    assert.equal((await store.thread(thread.id, "bo"))?.unread, 0);
    const reply = await store.post({ threadId: thread.id, author: { id: "bo", name: "Bo" }, body: "Yes, zebrafish is fine.", mentions: [] });
    assert.equal((await store.thread(thread.id, "ada"))?.unread, 1);

    await store.setStatus(thread.id, "RESOLVED", "ada");
    assert.deepEqual((await store.threads(run.id, "ada", { status: "OPEN" })).filter((item) => item.id === thread.id), []);
    await store.setStatus(thread.id, "OPEN", "bo");
    assert.equal((await store.thread(thread.id, "bo"))?.status, "OPEN");

    await store.redact(reply.id, "ada");
    const redacted = (await store.messages(thread.id)).find((message) => message.id === reply.id);
    assert.equal(redacted?.body, "");
    assert.ok(redacted?.redactedAt);
    // Redacted words are gone from search, and a redacted message is not unread.
    assert.equal((await store.thread(thread.id, "ada"))?.unread, 0);
    assert.deepEqual(
      (await store.threads(run.id, "ada", { q: "fine" })).map((item) => item.id),
      [],
    );
    socket.close();
  } finally {
    if (threadId) {
      await pool.query("delete from discussion_reads where thread_id = $1", [threadId]);
      await pool.query("delete from discussion_messages where thread_id = $1", [threadId]);
      await pool.query("delete from discussion_threads where id = $1", [threadId]);
    }
    await new Promise<void>((resolve) => live.close(() => resolve()));
    await source.close();
    await pool.end();
  }
});

test("credentials resolve personal, then space; values are sealed at rest and never listed", { skip: !databaseUrl() }, async () => {
  const pool = new Pool({ connectionString: databaseUrl() as string, max: 2 });
  const { PostgresCredentials, PostgresSpace } = await import("@caidlc/space");
  const { secretKey } = await import("@caidlc/core");
  await new PostgresSpace(pool).migrate();
  const store = new PostgresCredentials(pool, secretKey("t".repeat(40)));
  await store.migrate();
  const spaceId = "1e0c7f6a-3b2d-4c5e-8f9a-0b1c2d3e4f5a";
  const person = "test-person-slice19";
  try {
    assert.equal(await store.resolve({ kind: "anthropic", spaceId, personId: person }), undefined);
    await store.set({ kind: "anthropic", level: "space", ownerId: spaceId, value: "sk-space-0000-aaaa", setBy: "owner" });
    assert.equal((await store.resolve({ kind: "anthropic", spaceId, personId: person }))?.level, "space");
    await store.set({ kind: "anthropic", level: "personal", ownerId: person, value: "sk-mine-1111-bbbb", setBy: person });
    const mine = await store.resolve({ kind: "anthropic", spaceId, personId: person });
    assert.deepEqual([mine?.level, mine?.value], ["personal", "sk-mine-1111-bbbb"]);
    // Another member gets the space key, not this member's.
    assert.equal((await store.resolve({ kind: "anthropic", spaceId, personId: "someone-else" }))?.value, "sk-space-0000-aaaa");
    const listed = await store.list({ spaceId, personId: person });
    assert.deepEqual(listed.map((item) => [item.level, item.last4]).sort(), [["personal", "bbbb"], ["space", "aaaa"]]);
    assert.doesNotMatch(JSON.stringify(listed), /sk-mine|sk-space/);
    const raw = await pool.query<{ sealed: string }>("select sealed from credentials where owner_id = any($1)", [[spaceId, person]]);
    assert.ok(raw.rows.every((row) => !row.sealed.includes("sk-")));
    await store.remove({ kind: "anthropic", level: "personal", ownerId: person });
    assert.equal((await store.resolve({ kind: "anthropic", spaceId, personId: person }))?.level, "space");
  } finally {
    await pool.query("delete from credentials where owner_id = any($1)", [[spaceId, person]]);
    await pool.end();
  }
});

test("notifications: one per key and person, unread counts, and only their own person reads one", { skip: !databaseUrl() }, async () => {
  const pool = new Pool({ connectionString: databaseUrl() as string, max: 2 });
  const { PostgresNotifications } = await import("@caidlc/space");
  const store = new PostgresNotifications(pool);
  await store.migrate();
  const person = "test-person-slice20";
  try {
    const base = { personId: person, spaceId: null, runId: "run_t20", kind: "needs-you" as const, title: "Your run is waiting", href: "/intents/run_t20" };
    await store.notify({ ...base, key: "run_t20:approve:a" });
    await store.notify({ ...base, key: "run_t20:approve:a" });
    await store.notify({ ...base, kind: "run-finished", title: "Your run finished", key: "run_t20:finished" });
    assert.equal(await store.unread(person), 2);
    const [latest] = await store.list(person);
    assert.equal(latest?.title, "Your run finished");
    assert.equal(await store.markRead("someone-else", latest?.id ?? ""), undefined);
    assert.equal(await store.unread(person), 2);
    assert.equal((await store.markRead(person, latest?.id ?? ""))?.href, "/intents/run_t20");
    assert.equal(await store.unread(person), 1);
    await store.markAllRead(person);
    assert.equal(await store.unread(person), 0);
  } finally {
    await pool.query("delete from notifications where person_id = $1", [person]);
    await pool.end();
  }
});

test("board automation: a space stores its toggles, and a run keeps the copy it opened with", { skip: !databaseUrl() }, async () => {
  const pool = new Pool({ connectionString: databaseUrl() as string, max: 2 });
  const { PostgresExecution } = await import("@caidlc/execution");
  const { PostgresSpace } = await import("@caidlc/space");
  const executions = new PostgresExecution(pool);
  const spaces = new PostgresSpace(pool);
  await executions.migrate();
  await spaces.migrate();
  const sample = await pool.query<{ intent_id: string; workflow_owner: string; workflow_id: string; workflow_version: number }>(
    "select intent_id, workflow_owner, workflow_id, workflow_version from executions order by started_at desc limit 1",
  );
  const source = sample.rows[0];
  const space = await spaces.create({ name: `slice20b-${Date.now()}` });
  const runId = `run_slice20b_${Date.now()}`;
  try {
    assert.equal(space.settings.automation.autoApprovePlans.on, false);
    const setBy = { id: "owner-1", name: "Owner" };
    const on = await spaces.saveSettings(space.id, {
      ...space.settings,
      automation: { autoStart: { on: true, setBy }, autoApprovePlans: { on: true, setBy }, defaultScopeId: "bugfix" },
    });
    assert.deepEqual((await spaces.get(space.id))?.settings.automation, on.settings.automation);
    if (source) {
      const header = await executions.open({
        executionId: runId,
        intentId: source.intent_id,
        workflow: { owner: source.workflow_owner as "SYSTEM", workflowId: source.workflow_id, version: Number(source.workflow_version) },
        scopeId: "bugfix",
        spaceId: space.id,
        settings: on.settings,
      });
      assert.equal(header.settings?.automation.autoApprovePlans.on, true);
      // Turning the toggle off on the space leaves the open run's copy as it was.
      await spaces.saveSettings(space.id, {
        ...on.settings,
        automation: { ...on.settings.automation, autoApprovePlans: { on: false, setBy } },
      });
      assert.equal((await executions.get(runId))?.settings?.automation.autoApprovePlans.on, true);
      assert.equal((await spaces.get(space.id))?.settings.automation.autoApprovePlans.on, false);
    }
  } finally {
    await pool.query("delete from executions where id = $1", [runId]);
    await pool.query("delete from spaces where id = $1", [space.id]);
    await pool.end();
  }
});

test("MCP calls: an execution records each tool call with its target and reads them back in order (slice 22)", { skip: !databaseUrl() }, async () => {
  const pool = new Pool({ connectionString: databaseUrl() as string, max: 2 });
  const { PostgresExecution } = await import("@caidlc/execution");
  const executions = new PostgresExecution(pool);
  await executions.migrate();
  const run = (await pool.query<{ id: string }>("select id from executions order by started_at desc limit 1")).rows[0];
  if (!run) {
    await pool.end();
    return;
  }
  const stageInstanceId = `${run.id}:slice22-test`;
  try {
    await executions.recordMcpCall({ executionId: run.id, stageInstanceId, tool: "get_artifact", target: "id=requirements", ok: true, ms: 12.6 });
    await executions.recordMcpCall({ executionId: run.id, stageInstanceId, tool: "create_artifact", target: null, ok: false, ms: 3 });
    const calls = (await executions.mcpCalls(run.id)).filter((call) => call.stageInstanceId === stageInstanceId);
    assert.deepEqual(
      calls.map((call) => [call.tool, call.target, call.ok, call.ms]),
      [
        ["get_artifact", "id=requirements", true, 13],
        ["create_artifact", null, false, 3],
      ],
    );
  } finally {
    await pool.query("delete from execution_mcp_calls where stage_instance_id = $1", [stageInstanceId]);
    await pool.end();
  }
});
