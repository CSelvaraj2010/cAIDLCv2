import { readFileSync } from "node:fs";
import { Pool } from "pg";
import { listenForNotices, postgresDocStore, postgresRowLoader } from "./postgres.js";
import { DraftDocs } from "./yjs.js";
import { createRealtimeServer } from "./server.js";

/**
 * pnpm --filter @caidlc/realtime dev
 * Reads DATABASE_URL and CAIDLC_REALTIME_SECRET (32+ chars, shared with the web app that signs scope tokens).
 * Listens on CAIDLC_REALTIME_HOST:CAIDLC_REALTIME_PORT, default 127.0.0.1:4200.
 */
function loadEnvFile(): void {
  let text: string;
  try {
    text = readFileSync(new URL("../../../.env", import.meta.url), "utf8");
  } catch {
    return;
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    const at = trimmed.indexOf("=");
    if (trimmed.startsWith("#") || at <= 0) continue;
    const key = trimmed.slice(0, at).trim();
    if (process.env[key] === undefined) process.env[key] = trimmed.slice(at + 1).trim();
  }
}

async function main(): Promise<void> {
  loadEnvFile();
  const databaseUrl = process.env.DATABASE_URL;
  const secret = process.env.CAIDLC_REALTIME_SECRET;
  if (!databaseUrl || !secret || secret.length < 32) {
    console.error("DATABASE_URL and CAIDLC_REALTIME_SECRET (at least 32 characters) are required");
    process.exitCode = 1;
    return;
  }
  const host = process.env.CAIDLC_REALTIME_HOST ?? "127.0.0.1";
  const port = Number(process.env.CAIDLC_REALTIME_PORT ?? "4200");
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const source = await listenForNotices(databaseUrl);
  // A dropped idle connection is logged, not fatal.
  pool.on("error", (error) => console.error(`[realtime] postgres connection error: ${error.message}`));
  const docs = new DraftDocs(await postgresDocStore(pool));
  const server = createRealtimeServer({ secret, source, loadRow: postgresRowLoader(pool), docs });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(port, host, () => resolveListen());
  });
  console.log(JSON.stringify({ realtime: `ws://${host}:${port}/ws`, drafts: `ws://${host}:${port}/yjs/<draft:id>` }));
  await new Promise<void>((resolveStop) => {
    process.once("SIGINT", () => resolveStop());
    process.once("SIGTERM", () => resolveStop());
  });
  await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  await source.close();
  await pool.end();
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
