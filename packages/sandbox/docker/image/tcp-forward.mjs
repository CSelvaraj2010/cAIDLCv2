import net from "node:net";

const target = process.env.CAIDLC_FORWARD_TARGET ?? "";
const listenPort = Number(process.env.CAIDLC_FORWARD_PORT ?? "");
const colon = target.lastIndexOf(":");
const host = colon <= 0 ? "" : target.slice(0, colon);
const port = colon <= 0 ? 0 : Number(target.slice(colon + 1));
if (!host || !Number.isInteger(port) || port <= 0 || !Number.isInteger(listenPort) || listenPort <= 0) {
  process.stderr.write("tcp forward is missing its target\n");
  process.exit(1);
}

const server = net.createServer((client) => {
  const upstream = net.connect({ host, port });
  const fail = () => {
    client.destroy();
    upstream.destroy();
  };
  upstream.on("error", fail);
  client.on("error", fail);
  client.on("end", () => upstream.end());
  upstream.on("end", () => client.end());
  client.pipe(upstream);
  upstream.pipe(client);
});

server.on("error", () => {
  process.stderr.write("tcp forward failed to listen\n");
  process.exit(1);
});

server.listen(listenPort, "0.0.0.0");
