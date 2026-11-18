import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";
import { signScopeToken } from "@caidlc/core";
import { WebSocket } from "ws";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";
import { createRealtimeServer } from "./server.js";
import { DraftDocs, type DocStore, type DraftFields } from "./yjs.js";

const secret = "y".repeat(40);
const draftId = "4c1b9d2e-7f3a-4b5c-8d6e-9f0a1b2c3d4e";
const stored = new Map<string, Uint8Array[]>();
const writes: DraftFields[] = [];
const store: DocStore = {
  // As slow as Postgres: a client's first sync message arrives before the document has loaded.
  load: async (name) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return stored.get(name) ?? [];
  },
  append: async (name, update) => void stored.set(name, [...(stored.get(name) ?? []), update]),
  compact: async (name, merged) => void stored.set(name, [merged]),
  seed: async (name) =>
    name === draftId ? { text: "Fix slugify", scopeId: "bugfix", depth: null, testStrategy: null, skipStages: [] } : undefined,
  writeBack: async (_name, fields) => void writes.push(fields),
};
const docs = new DraftDocs(store, { writeBackMs: 20 });
const server = createRealtimeServer({
  secret,
  source: { subscribe: () => () => undefined },
  loadRow: async () => undefined,
  docs,
});
let base = "";

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  base = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/yjs`;
});
after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const until = async (check: () => boolean, ms = 3000) => {
  const deadline = Date.now() + ms;
  while (!check()) {
    if (Date.now() > deadline) throw new Error("timed out");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

function member(sub: string, room = `draft:${draftId}`, channel = room) {
  const doc = new Y.Doc();
  const token = signScopeToken({ sub, name: sub, channel }, secret);
  const provider = new WebsocketProvider(base, room, doc, {
    WebSocketPolyfill: WebSocket as unknown as typeof globalThis.WebSocket,
    params: { token },
    disableBc: true,
    maxBackoffTime: 200,
  });
  return { doc, provider };
}

/** Leave like a closed tab: the provider, its awareness timer, and the document all go. */
function leave(member: { doc: Y.Doc; provider: WebsocketProvider }): void {
  member.provider.destroy();
  member.provider.awareness.destroy();
  member.doc.destroy();
}

test("two members edit one draft live; fields write back to the row; presence carries who is where", async () => {
  const a = member("ada");
  await until(() => a.provider.synced);
  // A new document is seeded from the draft row.
  assert.equal(a.doc.getText("text").toString(), "Fix slugify");
  assert.equal(a.doc.getMap("draft").get("scopeId"), "bugfix");

  const b = member("bo");
  await until(() => b.provider.synced);
  assert.equal(b.doc.getText("text").toString(), "Fix slugify");

  // Concurrent edits in the same text merge instead of overwriting.
  a.doc.getText("text").insert(11, " in src/slug.js");
  b.doc.getText("text").insert(0, "Please: ");
  await until(() => a.doc.getText("text").toString() === b.doc.getText("text").toString() && a.doc.getText("text").length > 30);
  assert.equal(a.doc.getText("text").toString(), "Please: Fix slugify in src/slug.js");

  b.doc.getMap("draft").set("skipStages", ["deployment-pipeline"]);
  await until(() => JSON.stringify(a.doc.getMap("draft").get("skipStages")) === '["deployment-pipeline"]');

  a.provider.awareness.setLocalStateField("user", { name: "ada", field: "text" });
  await until(() => [...b.provider.awareness.getStates().values()].some((state) => (state.user as { field?: string } | undefined)?.field === "text"));

  await until(() => writes.some((fields) => fields.text === "Please: Fix slugify in src/slug.js" && fields.skipStages.length === 1));

  leave(b);
  await until(() => [...a.provider.awareness.getStates().keys()].length === 1);
  leave(a);
  await until(() => docs.openCount() === 0);
  // Reopening reads the persisted updates, not the seed.
  const c = member("cy");
  await until(() => c.provider.synced);
  assert.equal(c.doc.getText("text").toString(), "Please: Fix slugify in src/slug.js");
  leave(c);
});

test("a token for another draft, or for an intent channel, is refused", async () => {
  const other = "0a7c3e1d-5b2f-4c8a-9d6e-1f2a3b4c5d6e";
  for (const channel of [`draft:${other}`, "intent:run_x"]) {
    const refused = await new Promise<number>((resolve) => {
      const socket = new WebSocket(`${base}/draft:${draftId}?token=${encodeURIComponent(signScopeToken({ sub: "m", channel }, secret))}`);
      socket.on("unexpected-response", (_request, response) => resolve(response.statusCode ?? 0));
      socket.on("open", () => resolve(101));
      socket.on("error", () => undefined);
    });
    assert.equal(refused, 401, channel);
  }
});
