import assert from "node:assert/strict";
import test from "node:test";
import { draftSchema } from "./draft.js";
import { intentInputSchema } from "./event.js";
import { deliveryComment, intentFromIssue, linearTracker, TrackerError } from "./tracker.js";

type Call = { url: string; headers: Record<string, string>; query: string; variables: Record<string, unknown> };

function fakeLinear(responses: unknown[], status = 200) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    const body = JSON.parse(init.body ?? "{}") as { query: string; variables: Record<string, unknown> };
    calls.push({ url, headers: init.headers, query: body.query, variables: body.variables });
    const next = responses.shift() ?? {};
    return { status, ok: status >= 200 && status < 300, json: async () => next };
  };
  return { calls, fetch };
}

const node = {
  id: "uuid-1",
  identifier: "ENG-12",
  title: "Slugify collapses whitespace",
  url: "https://linear.app/acme/issue/ENG-12",
  priority: 2,
  updatedAt: "2026-11-20T10:00:00.000Z",
  state: { name: "Todo", type: "unstarted" },
  team: { key: "ENG" },
  labels: { nodes: [{ name: "bug" }] },
};

test("the Linear client lists teams and open issues, sending a personal key as is", async () => {
  const linear = fakeLinear([
    { data: { teams: { nodes: [{ id: "t1", key: "ENG", name: "Engineering" }] } } },
    { data: { issues: { nodes: [node] } } },
    { data: { issues: { nodes: [] } } },
  ]);
  const tracker = linearTracker({ token: "lin_api_secret", fetch: linear.fetch });
  assert.deepEqual(await tracker.teams(), [{ id: "t1", key: "ENG", name: "Engineering" }]);
  assert.equal(linear.calls[0]?.url, "https://api.linear.app/graphql");
  assert.equal(linear.calls[0]?.headers.authorization, "lin_api_secret");
  const [issue] = await tracker.issues({ teams: ["ENG"], query: "slug" });
  assert.deepEqual(issue, {
    id: "uuid-1",
    key: "ENG-12",
    title: "Slugify collapses whitespace",
    url: "https://linear.app/acme/issue/ENG-12",
    state: "Todo",
    team: "ENG",
    priority: 2,
    labels: ["bug"],
    updatedAt: "2026-11-20T10:00:00.000Z",
  });
  const filter = linear.calls[1]?.variables.filter as Record<string, unknown>;
  assert.deepEqual(filter.team, { key: { in: ["ENG"] } });
  assert.deepEqual(filter.state, { type: { nin: ["completed", "canceled"] } });
  assert.deepEqual(filter.or, [{ title: { containsIgnoreCase: "slug" } }, { description: { containsIgnoreCase: "slug" } }]);
  await tracker.issues({ teams: ["ENG"], query: "eng-12" });
  assert.deepEqual((linear.calls[2]?.variables.filter as Record<string, unknown>).or, [{ number: { eq: 12 }, team: { key: { eq: "ENG" } } }]);
  assert.equal(linearTracker({ token: "oauth_tok", fetch: fakeLinear([{ data: { teams: { nodes: [] } } }]).fetch }).kind, "linear");
});

test("an OAuth token is sent as Bearer, and a refused key never appears in the error", async () => {
  const oauth = fakeLinear([{ data: { teams: { nodes: [] } } }]);
  await linearTracker({ token: "oauth_tok", fetch: oauth.fetch }).teams();
  assert.equal(oauth.calls[0]?.headers.authorization, "Bearer oauth_tok");
  const refused = fakeLinear([{ errors: [{ message: "Authentication required", extensions: { code: "AUTHENTICATION_ERROR" } }] }], 400);
  await assert.rejects(
    linearTracker({ token: "lin_api_secret", fetch: refused.fetch }).teams(),
    (error: unknown) => error instanceof TrackerError && error.status === 401 && /key was refused/.test(error.message) && !error.message.includes("lin_api_secret"),
  );
});

test("an issue reads with its comments in order, comments are posted, and completion picks the first done state", async () => {
  const linear = fakeLinear([
    {
      data: {
        issue: {
          ...node,
          description: "Runs of spaces should become one hyphen.",
          comments: {
            nodes: [
              { body: "Also tabs.", createdAt: "2026-11-21T09:00:00.000Z", user: { name: "Bo" } },
              { body: "Seen in prod.", createdAt: "2026-11-20T09:00:00.000Z", user: { name: "Ada" } },
            ],
          },
          attachments: { nodes: [{ title: "Screenshot", url: "https://example.com/s.png" }] },
        },
      },
    },
    { data: { commentCreate: { success: true } } },
    { data: { issue: { team: { states: { nodes: [{ id: "s2", name: "Shipped", position: 2 }, { id: "s1", name: "Done", position: 1 }] } } } } },
    { data: { issueUpdate: { success: true } } },
  ]);
  const tracker = linearTracker({ token: "lin_api_x", fetch: linear.fetch });
  const issue = await tracker.issue("ENG-12");
  assert.deepEqual(
    issue.comments.map((comment) => comment.author),
    ["Ada", "Bo"],
  );
  await tracker.comment("uuid-1", "Delivered.");
  assert.deepEqual(linear.calls[1]?.variables, { input: { issueId: "uuid-1", body: "Delivered." } });
  assert.equal(await tracker.complete?.("uuid-1"), "Done");
  assert.deepEqual(linear.calls[3]?.variables, { id: "uuid-1", input: { stateId: "s1" } });

  const intent = intentFromIssue(issue);
  assert.match(intent.text, /^ENG-12: Slugify collapses whitespace\n\nRuns of spaces should become one hyphen\./);
  assert.match(intent.text, /Ada \(2026-11-20\):\nSeen in prod\.\n\nBo \(2026-11-21\):\nAlso tabs\./);
  assert.match(intent.text, /- \[Screenshot\]\(https:\/\/example\.com\/s\.png\)/);
  assert.match(intent.text, /Tracker: https:\/\/linear\.app\/acme\/issue\/ENG-12$/);
  assert.deepEqual(intent.attachments, [{ title: "Screenshot", result: "linked in the intent text; the file itself was not copied" }]);
});

test("the delivery comment links the intent, branch and pull requests; drafts and runs carry the tracker", () => {
  const comment = deliveryComment({
    intentUrl: "http://localhost:3000/intents/run_1",
    branch: "aidlc/fix-slug-abc123",
    pullRequests: [
      { url: "https://github.com/acme/app/pull/7", number: 7, head: "aidlc/fix-slug-abc123" },
      { url: null, number: null, head: "aidlc/fix-slug-abc123" },
    ],
  });
  assert.match(comment, /^The AI-DLC intent for this issue delivered its work\./);
  assert.match(comment, /- Intent: http:\/\/localhost:3000\/intents\/run_1/);
  assert.match(comment, /- Pull request #7: https:\/\/github\.com\/acme\/app\/pull\/7/);
  assert.match(comment, /- Branch for review: `aidlc\/fix-slug-abc123`/);
  assert.match(deliveryComment({ intentUrl: "u", branch: null, pullRequests: [], merged: true }), /^Every pull request for this intent has merged\./);
  const tracker = { kind: "linear" as const, key: "ENG-12", id: "uuid-1", url: "https://linear.app/acme/issue/ENG-12" };
  assert.equal(
    draftSchema.parse({
      id: "9b7e2c4a-1d3f-4e5a-8b6c-0f1e2d3c4b5a",
      spaceId: "6f1d1b3e-7a52-4a1c-9d7e-2b8c4e1f0a11",
      text: "",
      scopeId: null,
      depth: null,
      testStrategy: null,
      skipStages: [],
      attachments: [],
      status: "DRAFT",
      runId: null,
      createdBy: null,
      updatedAt: "2026-11-22T10:00:00.000Z",
    }).tracker,
    null,
  );
  const input = intentInputSchema.parse({
    sessionId: "9b7e2c4a-1d3f-4e5a-8b6c-0f1e2d3c4b5a",
    text: "ENG-12: fix",
    spaceId: "6f1d1b3e-7a52-4a1c-9d7e-2b8c4e1f0a11",
    tracker,
  });
  assert.deepEqual(input.tracker, tracker);
  assert.equal(intentInputSchema.safeParse({ ...input, tracker: { ...tracker, key: "eng-12" } }).success, false);
});

test("a run's tracker status: linked, commented on delivery, closed on merge, and a failed sync until a retry", async () => {
  const { trackerStatusOf } = await import("./tracker.js");
  const linked = { type: "tracker-linked", payload: { kind: "linear", key: "ENG-7", url: "https://linear.app/x/issue/ENG-7", id: "i1" } };
  assert.equal(trackerStatusOf([{ type: "stage-started" }]), null);
  assert.equal(trackerStatusOf([linked])?.state, "linked");
  assert.equal(trackerStatusOf([linked, { type: "tracker-synced", payload: {} }])?.state, "commented");
  const failed = trackerStatusOf([linked, { type: "tracker-synced" }, { type: "delivery-merged" }, { type: "tracker-sync-failed", payload: { message: "key refused" } }]);
  assert.deepEqual([failed?.state, failed?.error, failed?.merged], ["failed", "key refused", true]);
  const closed = trackerStatusOf([linked, { type: "tracker-sync-failed", payload: { message: "x" } }, { type: "delivery-merged" }, { type: "tracker-completed", payload: { state: "Done" } }]);
  assert.deepEqual([closed?.state, closed?.completedAs, closed?.error], ["merged", "Done", null]);
});
