import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as awarenessProtocol from "y-protocols/awareness";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { WebSocket } from "ws";

/**
 * Co-editing of draft intents (ADR 0002, slice 17). One shared Y.Doc per draft, kept in memory while any
 * member has it open. The protocol is y-websocket's: sync (0) and awareness (1) messages, so the browser
 * uses the stock WebsocketProvider. Updates are persisted as they arrive; the draft's fields are written
 * back to its row a moment after edits settle, so Start still reads one record.
 */

const messageSync = 0;
const messageAwareness = 1;

/** The draft fields the document holds. Attachments stay on the row; a version counter announces changes. */
export type DraftFields = {
  text: string;
  scopeId: string | null;
  depth: string | null;
  testStrategy: string | null;
  skipStages: string[];
  /** The agent CLI chosen in Compose (slice 39). */
  cli?: string | null;
};

export type DocStore = {
  /** Persisted updates for a document, oldest first. Empty for a new document. */
  load(name: string): Promise<Uint8Array[]>;
  append(name: string, update: Uint8Array): Promise<void>;
  /** Replace a document's updates with one merged update. */
  compact(name: string, merged: Uint8Array, upTo: number): Promise<void>;
  /** The draft row, to seed a document that has never been opened. Undefined when it does not exist. */
  seed(name: string): Promise<DraftFields | undefined>;
  writeBack(name: string, fields: DraftFields): Promise<void>;
};

/** The fields as the document holds them now. */
export function fieldsOf(doc: Y.Doc): DraftFields {
  const map = doc.getMap("draft");
  const skip = map.get("skipStages");
  const str = (key: string) => {
    const value = map.get(key);
    return typeof value === "string" && value.length > 0 ? value : null;
  };
  return {
    text: doc.getText("text").toString(),
    scopeId: str("scopeId"),
    depth: str("depth"),
    testStrategy: str("testStrategy"),
    skipStages: Array.isArray(skip) ? skip.filter((item): item is string => typeof item === "string") : [],
    cli: str("cli"),
  };
}

function seedDoc(doc: Y.Doc, fields: DraftFields): void {
  doc.transact(() => {
    doc.getText("text").insert(0, fields.text);
    const map = doc.getMap("draft");
    map.set("scopeId", fields.scopeId ?? "");
    map.set("depth", fields.depth ?? "");
    map.set("testStrategy", fields.testStrategy ?? "");
    map.set("skipStages", fields.skipStages);
    map.set("cli", fields.cli ?? "");
    map.set("attachmentsVersion", 0);
  }, "seed");
}

type Shared = {
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  conns: Map<WebSocket, Set<number>>;
  writeBack: ReturnType<typeof setTimeout> | null;
  updates: number;
};

export class DraftDocs {
  private readonly docs = new Map<string, Promise<Shared>>();

  constructor(
    private readonly store: DocStore,
    private readonly options: { writeBackMs?: number; compactEvery?: number } = {},
  ) {}

  /** Joins a socket to a draft's document. The caller has already checked the member's token. */
  async join(name: string, ws: WebSocket): Promise<void> {
    // The client sends its first sync message as soon as the socket opens, before the document has
    // loaded from Postgres. Queue what arrives meanwhile, or that message is lost and it never syncs.
    ws.binaryType = "arraybuffer";
    const early: Uint8Array[] = [];
    let ready: Shared | null = null;
    const handle = (shared: Shared, message: Uint8Array) => {
      try {
        this.receive(shared, ws, message);
      } catch {
        ws.close(4002, "unreadable message");
      }
    };
    ws.on("message", (data: ArrayBuffer | Buffer) => {
      const message = new Uint8Array(data instanceof ArrayBuffer ? data : data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
      if (ready) handle(ready, message);
      else early.push(message);
    });
    let gone = false;
    ws.on("close", () => {
      gone = true;
      if (ready) this.leave(name, ready, ws);
    });
    const shared = await this.open(name);
    if (gone) return;
    shared.conns.set(ws, new Set());
    ready = shared;
    // Start the sync: our state vector, then everyone's presence.
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, messageSync);
    syncProtocol.writeSyncStep1(encoder, shared.doc);
    send(ws, encoding.toUint8Array(encoder));
    const states = shared.awareness.getStates();
    if (states.size > 0) {
      const presence = encoding.createEncoder();
      encoding.writeVarUint(presence, messageAwareness);
      encoding.writeVarUint8Array(presence, awarenessProtocol.encodeAwarenessUpdate(shared.awareness, [...states.keys()]));
      send(ws, encoding.toUint8Array(presence));
    }
    for (const message of early.splice(0)) handle(shared, message);
  }

  /** Documents currently open, for tests. */
  openCount(): number {
    return this.docs.size;
  }

  private open(name: string): Promise<Shared> {
    const existing = this.docs.get(name);
    if (existing) return existing;
    const opening = (async () => {
      const doc = new Y.Doc();
      const updates = await this.store.load(name);
      if (updates.length > 0) {
        Y.applyUpdate(doc, Y.mergeUpdates(updates), "load");
      } else {
        const fields = await this.store.seed(name);
        if (!fields) throw new Error(`Draft ${name} does not exist`);
        seedDoc(doc, fields);
        await this.store.append(name, Y.encodeStateAsUpdate(doc));
      }
      const awareness = new awarenessProtocol.Awareness(doc);
      awareness.setLocalState(null);
      const shared: Shared = { doc, awareness, conns: new Map(), writeBack: null, updates: updates.length };
      doc.on("update", (update: Uint8Array, origin: unknown) => {
        if (origin === "load") return;
        void this.store.append(name, update).catch(() => undefined);
        shared.updates += 1;
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, messageSync);
        syncProtocol.writeUpdate(encoder, update);
        const message = encoding.toUint8Array(encoder);
        for (const conn of shared.conns.keys()) send(conn, message);
        this.scheduleWriteBack(name, shared);
      });
      awareness.on("update", ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
        const changed = [...added, ...updated, ...removed];
        if (origin instanceof WebSocket) {
          const owned = shared.conns.get(origin);
          if (owned) {
            for (const id of added) owned.add(id);
            for (const id of removed) owned.delete(id);
          }
        }
        const encoder = encoding.createEncoder();
        encoding.writeVarUint(encoder, messageAwareness);
        encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, changed));
        const message = encoding.toUint8Array(encoder);
        for (const conn of shared.conns.keys()) send(conn, message);
      });
      return shared;
    })();
    this.docs.set(name, opening);
    opening.catch(() => this.docs.delete(name));
    return opening;
  }

  private receive(shared: Shared, ws: WebSocket, message: Uint8Array): void {
    const decoder = decoding.createDecoder(message);
    const type = decoding.readVarUint(decoder);
    if (type === messageSync) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, messageSync);
      syncProtocol.readSyncMessage(decoder, encoder, shared.doc, ws);
      if (encoding.length(encoder) > 1) send(ws, encoding.toUint8Array(encoder));
    } else if (type === messageAwareness) {
      awarenessProtocol.applyAwarenessUpdate(shared.awareness, decoding.readVarUint8Array(decoder), ws);
    }
  }

  private scheduleWriteBack(name: string, shared: Shared): void {
    if (shared.writeBack) clearTimeout(shared.writeBack);
    shared.writeBack = setTimeout(() => {
      shared.writeBack = null;
      void this.store.writeBack(name, fieldsOf(shared.doc)).catch(() => undefined);
      const every = this.options.compactEvery ?? 200;
      if (shared.updates >= every) {
        const merged = Y.encodeStateAsUpdate(shared.doc);
        shared.updates = 0;
        void this.store.compact(name, merged, Date.now()).catch(() => undefined);
      }
    }, this.options.writeBackMs ?? 400);
  }

  private leave(name: string, shared: Shared, ws: WebSocket): void {
    const owned = shared.conns.get(ws);
    shared.conns.delete(ws);
    if (owned && owned.size > 0) awarenessProtocol.removeAwarenessStates(shared.awareness, [...owned], null);
    if (shared.conns.size === 0) {
      // Last member left: write the fields now and let the document go.
      if (shared.writeBack) clearTimeout(shared.writeBack);
      shared.writeBack = null;
      void this.store.writeBack(name, fieldsOf(shared.doc)).catch(() => undefined);
      this.docs.delete(name);
      shared.awareness.destroy();
      shared.doc.destroy();
    }
  }
}

function send(ws: WebSocket, message: Uint8Array): void {
  if (ws.readyState !== WebSocket.OPEN) return;
  ws.send(message, (error) => {
    if (error) ws.close();
  });
}
