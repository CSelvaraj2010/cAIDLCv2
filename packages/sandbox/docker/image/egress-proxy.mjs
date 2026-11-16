import http from "node:http";
import net from "node:net";

const allowed = new Set(
  (process.env.CAIDLC_ALLOWED_DOMAINS ?? "")
    .split(",")
    .map((domain) => domain.trim())
    .filter((domain) => domain.length > 0),
);

const server = http.createServer((_req, res) => {
  res.writeHead(405);
  res.end();
});

server.on("connect", (req, clientSocket, head) => {
  const target = req.url ?? "";
  const colon = target.lastIndexOf(":");
  const host = colon === -1 ? "" : target.slice(0, colon);
  const port = colon === -1 ? 0 : Number(target.slice(colon + 1));
  if (!allowed.has(host) || port !== 443) {
    clientSocket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    return;
  }
  const upstream = net.connect({ host, port, family: 4 }, () => {
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) {
      upstream.write(head);
    }
    upstream.pipe(clientSocket);
    clientSocket.pipe(upstream);
  });
  upstream.on("error", () => {
    if (!clientSocket.destroyed) {
      clientSocket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    }
    upstream.destroy();
  });
  clientSocket.on("error", () => upstream.destroy());
});

server.listen(8080, "0.0.0.0");
