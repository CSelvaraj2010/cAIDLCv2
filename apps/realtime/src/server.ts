import { createServer, type IncomingMessage, type Server } from "node:http";
import { verifyScopeToken, type ScopeClaims } from "@caidlc/core";
import { WebSocket, WebSocketServer } from "ws";
import type { DraftDocs } from "./yjs.js";

/** One notice from the caidlc_intent channel. */
export type IntentNotice = {
  table: string;
  op: string;
  executionId: string;
  key: string | null;
};

/** Where notices come from. Postgres LISTEN in production; an emitter in tests. */
export type NoticeSource = {
  subscribe(listener: (notice: IntentNotice) => void): () => void;
};

/** Loads the changed row so subscribers get data, not just a ping. Undefined drops the notice. */
export type RowLoader = (notice: IntentNotice) => Promise<unknown | undefined>;

export type PushMessage = {
  type: "change";
  channel: string;
  table: string;
  op: string;
  key: string | null;
  row: unknown;
};

const allowedTables = new Set([
  "executions",
  "execution_events",
  "execution_outputs",
  "execution_gates",
  "execution_stages",
  "discussion_messages",
  "discussion_threads",
]);

/**
 * The live intent channel. A client connects to /ws?token=<scope token> for one intent channel and
 * receives each change to that run as it is written. It can send {"type":"refresh","token":...} to
 * extend the grant; when the grant lapses the socket closes with 4001 and the client reconnects with
 * a fresh token. A removed member therefore keeps access at most until the token expires.
 */
export function createRealtimeServer(options: {
  secret: string;
  source: NoticeSource;
  loadRow: RowLoader;
  /** Draft co-editing (slice 17). Absent: /yjs refuses. */
  docs?: DraftDocs;
  /** Milliseconds between heartbeats. */
  heartbeatMs?: number;
  now?: () => number;
}): Server {
  const now = options.now ?? Date.now;
  const http = createServer((request, response) => {
    if (request.url === "/health") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 });
  // Yjs updates carry a draft's text; a pasted spec can be larger than a channel message.
  const docSockets = new WebSocketServer({ noServer: true, maxPayload: 2 * 1024 * 1024 });
  const docClients = new Set<WebSocket>();
  const byChannel = new Map<string, Set<Client>>();

  type Client = { socket: WebSocket; claims: ScopeClaims; alive: boolean; expiry: NodeJS.Timeout };

  /** Who is viewing a channel, one entry per member, sent to everyone on it. */
  const announce = (channel: string) => {
    const members = byChannel.get(channel);
    if (!members) return;
    const viewers = new Map<string, { sub: string; name: string | null }>();
    for (const client of members) viewers.set(client.claims.sub, { sub: client.claims.sub, name: client.claims.name ?? null });
    const text = JSON.stringify({ type: "presence", channel, viewers: [...viewers.values()] });
    for (const client of members) {
      if (client.socket.readyState === WebSocket.OPEN) client.socket.send(text);
    }
  };

  const expire = (client: Client) => {
    clearTimeout(client.expiry);
    const wait = Math.max(0, client.claims.exp * 1000 - now());
    client.expiry = setTimeout(() => client.socket.close(4001, "token expired"), wait);
  };

  http.on("upgrade", (request: IncomingMessage, socket, head) => {
    const url = new URL(request.url ?? "/", "http://realtime");
    const token = url.searchParams.get("token") ?? "";
    // /yjs/<room>: a draft's shared document. The token must grant exactly that room.
    if (url.pathname.startsWith("/yjs/")) {
      const room = decodeURIComponent(url.pathname.slice("/yjs/".length));
      const granted = verifyScopeToken(token, options.secret, now());
      const docs = options.docs;
      if (!docs || !granted || granted.channel !== room || !room.startsWith("draft:")) {
        socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        socket.destroy();
        return;
      }
      docSockets.handleUpgrade(request, socket, head, (ws) => {
        docClients.add(ws);
        const expiry = setTimeout(() => ws.close(4001, "token expired"), Math.max(0, granted.exp * 1000 - now()));
        ws.on("close", () => {
          clearTimeout(expiry);
          docClients.delete(ws);
        });
        docs.join(room.slice("draft:".length), ws).catch(() => ws.close(4004, "draft not found"));
      });
      return;
    }
    const claims = url.pathname === "/ws" ? verifyScopeToken(token, options.secret, now()) : undefined;
    if (!claims) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(request, socket, head, (ws) => {
      const client: Client = { socket: ws, claims, alive: true, expiry: setTimeout(() => undefined, 0) };
      expire(client);
      const members = byChannel.get(claims.channel) ?? new Set<Client>();
      members.add(client);
      byChannel.set(claims.channel, members);
      ws.send(JSON.stringify({ type: "subscribed", channel: claims.channel, exp: claims.exp }));
      announce(claims.channel);
      ws.on("pong", () => {
        client.alive = true;
      });
      ws.on("message", (data) => {
        let message: unknown;
        try {
          message = JSON.parse(String(data));
        } catch {
          return;
        }
        if (message !== null && typeof message === "object" && (message as { type?: unknown }).type === "refresh") {
          const next = verifyScopeToken(String((message as { token?: unknown }).token ?? ""), options.secret, now());
          // A refresh may only extend the same grant: same subject, same channel.
          if (next && next.channel === client.claims.channel && next.sub === client.claims.sub) {
            client.claims = next;
            expire(client);
            ws.send(JSON.stringify({ type: "refreshed", exp: next.exp }));
          } else {
            ws.send(JSON.stringify({ type: "refresh-refused" }));
          }
        }
      });
      ws.on("close", () => {
        clearTimeout(client.expiry);
        members.delete(client);
        if (members.size === 0) byChannel.delete(claims.channel);
        else announce(claims.channel);
      });
    });
  });

  const unsubscribe = options.source.subscribe((notice) => {
    if (!allowedTables.has(notice.table)) return;
    const channel = `intent:${notice.executionId}`;
    const members = byChannel.get(channel);
    if (!members || members.size === 0) return;
    options
      .loadRow(notice)
      .then((row) => {
        if (row === undefined) return;
        const message: PushMessage = { type: "change", channel, table: notice.table, op: notice.op, key: notice.key, row };
        const text = JSON.stringify(message);
        for (const client of members) {
          if (client.socket.readyState === WebSocket.OPEN) client.socket.send(text);
        }
      })
      .catch(() => undefined);
  });

  const heartbeat = setInterval(() => {
    for (const members of byChannel.values()) {
      for (const client of members) {
        if (!client.alive) {
          client.socket.terminate();
          continue;
        }
        client.alive = false;
        client.socket.ping();
      }
    }
  }, options.heartbeatMs ?? 30_000);
  heartbeat.unref();

  http.on("close", () => {
    clearInterval(heartbeat);
    unsubscribe();
    for (const members of byChannel.values()) {
      for (const client of members) {
        clearTimeout(client.expiry);
        client.socket.terminate();
      }
    }
    sockets.close();
    for (const ws of docClients) ws.terminate();
    docSockets.close();
  });
  // close() waits for open connections, so end the sockets first; otherwise shutdown hangs on them.
  const closeServer = http.close.bind(http);
  http.close = ((callback?: (error?: Error) => void) => {
    for (const members of byChannel.values()) for (const client of members) client.socket.terminate();
    for (const ws of docClients) ws.terminate();
    http.closeAllConnections();
    return closeServer(callback);
  }) as typeof http.close;
  return http;
}
