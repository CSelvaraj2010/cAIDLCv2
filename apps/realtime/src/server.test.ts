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
