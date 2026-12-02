import { bindTrackerTeams, trackerIssueIntent, trackerIssues, trackerTeams, type TrackerDeps } from "./trackers.js";
import { checkDelivery, resyncTracker, type WatchDeps } from "./delivery-watch.js";
import { deleteIntent, deleteSpace, type DeletionDeps } from "./deletion.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
  answerLearning,
  bindRepository,
  answerPause,
  cancelRun,
  askQuorum,
  suggestForDraft,
  describeRun,
  OperationError,
  repairRun,
  repositoryBranches,
  removeRepository,
  verifyRepository,
  restartRun,
  startIntent,
  type OperationDeps,
} from "./operations.js";

const MAX_BODY_BYTES = 1024 * 1024;
const RUN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * The worker control API. The web app calls it from its server, never from a browser.
 *
 * GET  /health                      no token
 * POST /intents                     { text, scopeId?, spaceId?, depth?, testStrategy?, skipStages?, attachments?, draftId? } -> 202 { sessionId, runId }
 * GET  /intents/:runId                                      -> 200 run view
 * POST /intents/:runId/answer       { text } or { decision, feedback?, skipTo?, text? } or { questions } -> 202
 * POST /intents/:runId/sync-tracker Retries a failed tracker comment, or the close on merge (slice 34) -> 200
 * POST /intents/:runId/repair       Repair execution: lost lane runs fail, a parked lane poll is woken (slice 33) -> 200
 * POST /intents/:runId/learn        { stageId, selections } -> 202
 * POST /compose                    { spaceId?, text, scopes } -> 200 { scopeId, why, text }
 * POST /quorum                     { spaceId, personId?, context } -> 200 { answer }: a discussion's @quorum ask (slice 47)
 * POST /intents/:runId/cancel                               -> 200
 * PUT  /repository                  { url, baseBranch?, name? } -> 200 binding
 * POST /repository/verify           { spaceId } -> 200 { binding, verifiedAt }: checks the current binding again (slice 35)
 * GET  /repository/branches?spaceId= -> 200 { repositories: [{ repository, baseBranch, branches }] }: for an intent's base branch (slices 41, 42)
 * DELETE /repository?spaceId=&name=  -> 200 { removed }: one of a space's repositories (slice 42)
 * POST /repository/verify also takes a name, to verify one of several (slice 42)
 * DELETE /intents/:runId                                   -> 200 { intentId, runs }: the intent and all its runs (slice 38)
 * DELETE /spaces/:spaceId                                  -> 200 { intents, runs }: the space and everything in it (slice 38)
 */
export function createControlServer(options: { deps: OperationDeps; token: string }): Server {
  if (options.token.length < 32) {
    throw new Error("The control API token must be at least 32 characters");
  }
  const expected = digest(options.token);
  return createServer((request, response) => {
    handle(request, response, options.deps, expected).catch((error: unknown) => {
      if (!response.headersSent) {
        send(response, 500, { error: "Internal error" });
      }
      console.error(error instanceof Error ? error.message : error);
    });
  });
}

async function handle(
  request: IncomingMessage,
  response: ServerResponse,
  deps: OperationDeps,
  expected: Buffer,
): Promise<void> {
  const url = new URL(request.url ?? "/", "http://worker");
  const method = request.method ?? "GET";
  if (method === "GET" && url.pathname === "/health") {
    send(response, 200, { ok: true });
    return;
  }
  if (!authorized(request, expected)) {
    send(response, 401, { error: "Unauthorized" });
    return;
  }
  const parts = url.pathname.split("/").filter((part) => part.length > 0);
  try {
    if (parts.length === 2 && parts[0] === "intents" && method === "DELETE") {
      const runId = parts[1] ?? "";
      if (!RUN_ID.test(runId)) throw new OperationError(400, "Not a run id");
      send(response, 200, await deleteIntent(deps as DeletionDeps, runId));
      return;
    }
    if (parts.length === 2 && parts[0] === "spaces" && method === "DELETE") {
      const spaceId = parts[1] ?? "";
      if (!/^[0-9a-f-]{36}$/i.test(spaceId)) throw new OperationError(400, "Not a space id");
      send(response, 200, await deleteSpace(deps as DeletionDeps, spaceId));
      return;
    }
    if (parts.length === 1 && parts[0] === "repository" && method === "DELETE") {
      const spaceId = url.searchParams.get("spaceId") ?? "";
      const name = url.searchParams.get("name") ?? "";
      if (!spaceId || !name) throw new OperationError(400, "removing a repository needs the spaceId and its name");
      send(response, 200, await removeRepository(deps, spaceId, name));
      return;
    }
    if (parts.length === 2 && parts[0] === "repository" && parts[1] === "branches" && method === "GET") {
      const spaceId = url.searchParams.get("spaceId") ?? "";
      if (!spaceId) throw new OperationError(400, "branches needs the spaceId");
      send(response, 200, await repositoryBranches(deps, spaceId));
      return;
    }
    if (parts.length === 2 && parts[0] === "repository" && parts[1] === "verify" && method === "POST") {
      const body = await readJson(request);
      if (typeof body.spaceId !== "string" || !body.spaceId) throw new OperationError(400, "verify needs the spaceId");
      send(response, 200, await verifyRepository(deps, body.spaceId, undefined, typeof body.name === "string" && body.name ? body.name : undefined));
      return;
    }
    if (parts.length === 1 && parts[0] === "repository" && method === "PUT") {
      const body = await readJson(request);
      send(response, 200, await bindRepository(deps, { url: body.url, baseBranch: body.baseBranch, name: body.name, spaceId: body.spaceId, host: body.host }));
      return;
    }
    // Intake from Linear (slice 27): the worker holds the key; the web app checks membership first.
    if (parts[0] === "trackers") {
      const spaceId = url.searchParams.get("spaceId") ?? "";
      const tracker = deps as unknown as TrackerDeps;
      if (parts.length === 2 && parts[1] === "teams" && method === "GET") {
        send(response, 200, await trackerTeams(tracker, spaceId, url.searchParams.get("kind")));
        return;
      }
      if (parts.length === 1 && method === "PUT") {
        const body = await readJson(request);
        send(response, 200, { binding: await bindTrackerTeams(tracker, String(body.spaceId ?? ""), body.teams, body.kind) });
        return;
      }
      if (parts.length === 2 && parts[1] === "issues" && method === "GET") {
        send(response, 200, await trackerIssues(tracker, spaceId, url.searchParams.get("q") ?? undefined, url.searchParams.get("source") ?? undefined));
        return;
      }
      if (parts.length === 2 && parts[1] === "issue" && method === "GET") {
        send(response, 200, await trackerIssueIntent(tracker, spaceId, url.searchParams.get("key") ?? "", url.searchParams.get("kind") ?? undefined));
        return;
      }
    }
    if (parts[0] === "quorum" && parts.length === 1 && method === "POST") {
      const body = await readJson(request);
      send(response, 200, await askQuorum(deps, body));
      return;
    }
    if (parts[0] === "compose" && parts.length === 1 && method === "POST") {
      const body = await readJson(request);
      send(response, 200, await suggestForDraft(deps, body));
      return;
    }
    if (parts[0] !== "intents") {
      send(response, 404, { error: "Not found" });
      return;
    }
    if (parts.length === 1 && method === "POST") {
      const body = await readJson(request);
      send(response, 202, await startIntent(deps, body));
      return;
    }
    const runId = parts[1];
    if (runId === undefined || !RUN_ID.test(runId)) {
      send(response, 404, { error: "Not found" });
      return;
    }
    if (parts.length === 2 && method === "GET") {
      send(response, 200, await describeRun(deps, runId));
      return;
    }
    if (parts.length === 3 && method === "POST") {
      if (parts[2] === "answer") {
        const body = await readJson(request);
        await answerPause(deps, runId, "decision" in body || "questions" in body ? body : body.text);
        send(response, 202, { runId });
        return;
      }
      if (parts[2] === "learn") {
        const body = await readJson(request);
        await answerLearning(deps, runId, body.stageId, body.selections);
        send(response, 202, { runId });
        return;
      }
      if (parts[2] === "sync-tracker" && method === "POST") {
        send(response, 200, await resyncTracker(deps as WatchDeps, runId));
        return;
      }
      if (parts[2] === "repair" && method === "POST") {
        send(response, 200, await repairRun(deps, runId));
        return;
      }
      if (parts[2] === "check-delivery") {
        send(response, 200, await checkDelivery(deps as WatchDeps, runId));
        return;
      }
      if (parts[2] === "restart") {
        const body = await readJson(request);
        send(response, 202, await restartRun(deps, runId, body));
        return;
      }
      if (parts[2] === "cancel") {
        await cancelRun(deps, runId);
        send(response, 200, { runId, status: "CANCELLED" });
        return;
      }
    }
    send(response, 404, { error: "Not found" });
  } catch (error) {
    if (error instanceof OperationError) {
      send(response, error.status, { error: error.message });
      return;
    }
    if (error instanceof BodyError) {
      send(response, error.status, { error: error.message });
      return;
    }
    throw error;
  }
}

class BodyError extends Error {
  constructor(
    readonly status: 400 | 413 | 415,
    message: string,
  ) {
    super(message);
  }
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const type = request.headers["content-type"] ?? "";
  if (!type.toLowerCase().startsWith("application/json")) {
    throw new BodyError(415, "Body must be application/json");
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new BodyError(413, "Body is too large");
    }
    chunks.push(buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BodyError(400, "Body is not JSON");
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BodyError(400, "Body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function authorized(request: IncomingMessage, expected: Buffer): boolean {
  const header = request.headers.authorization;
  if (typeof header !== "string" || !header.startsWith("Bearer ")) {
    return false;
  }
  return timingSafeEqual(digest(header.slice("Bearer ".length)), expected);
}

function digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function send(response: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  response.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(text),
    "cache-control": "no-store",
  });
  response.end(text);
}
