import assert from "node:assert/strict";
import { test } from "node:test";
import type { DeliveryRecord, Tracker, TrackerBinding, TrackerIssueDetail } from "@caidlc/core";
import { OperationError } from "./operations.js";
import { bindTrackerTeams, syncTracker, trackerIssueIntent, trackerIssues, type TrackerDeps } from "./trackers.js";

const SPACE = "6f1d1b3e-7a52-4a1c-9d7e-2b8c4e1f0a11";

const issue: TrackerIssueDetail = {
  id: "uuid-1",
  key: "ENG-12",
  title: "Slugify collapses whitespace",
  url: "https://linear.app/acme/issue/ENG-12",
  state: "Todo",
  team: "ENG",
  priority: 2,
  labels: ["bug"],
  updatedAt: "2026-11-20T10:00:00.000Z",
  description: "Runs of spaces should become one hyphen.",
  comments: [],
  attachments: [],
};

function fake(options: { bound?: TrackerBinding } = {}) {
  const calls = { comments: [] as { id: string; body: string }[], completed: [] as string[], bound: [] as (TrackerBinding | null)[], issuesFor: [] as string[][] };
  let binding = options.bound;
  const tracker: Tracker = {
    kind: "linear",
    teams: async () => [
      { id: "t1", key: "ENG", name: "Engineering" },
      { id: "t2", key: "OPS", name: "Operations" },
    ],
    issues: async (request) => {
      calls.issuesFor.push([...request.teams]);
      return [issue];
    },
    issue: async (key) => (key === "OPS-3" ? { ...issue, key: "OPS-3", team: "OPS" } : issue),
    comment: async (id, body) => {
      calls.comments.push({ id, body });
    },
    complete: async (id) => {
      calls.completed.push(id);
      return "Done";
    },
  };
  const deps: TrackerDeps = {
    trackerFor: async () => tracker,
    space: {
      tracker: async () => binding,
      bindTracker: async (_spaceId, next) => {
        calls.bound.push(next);
        binding = next ?? undefined;
      },
    },
  };
  return { deps, calls };
}

async function refusal(promise: Promise<unknown>, status: number): Promise<string> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof OperationError);
    assert.equal(error.status, status);
    return error.message;
  }
  assert.fail("expected a refusal");
}

test("binding takes teams the key can see, refuses others, and unbinds with none", async () => {
  const { deps, calls } = fake();
  const bound = await bindTrackerTeams(deps, SPACE, ["ENG"]);
  assert.deepEqual(bound, { kind: "linear", teams: [{ id: "t1", key: "ENG", name: "Engineering" }] });
  assert.match(await refusal(bindTrackerTeams(deps, SPACE, ["ENG", "SALES"]), 400), /cannot see team SALES/);
  assert.equal(await bindTrackerTeams(deps, SPACE, []), null);
  assert.deepEqual(calls.bound.at(-1), null);
});

test("Intake lists only the bound teams' issues, and an issue outside them cannot be accepted", async () => {
  const unbound = fake();
  assert.deepEqual(await trackerIssues(unbound.deps, SPACE), { binding: null, issues: [] });
  const { deps, calls } = fake({ bound: { kind: "linear", teams: [{ id: "t1", key: "ENG", name: "Engineering" }] } });
  const listed = await trackerIssues(deps, SPACE, "slug");
  assert.equal(listed.issues[0]?.key, "ENG-12");
  assert.deepEqual(calls.issuesFor, [["ENG"]]);
  const accepted = await trackerIssueIntent(deps, SPACE, "ENG-12");
  assert.deepEqual(accepted.tracker, { kind: "linear", key: "ENG-12", id: "uuid-1", url: "https://linear.app/acme/issue/ENG-12" });
  assert.match(accepted.text, /^ENG-12: Slugify collapses whitespace/);
  assert.match(await refusal(trackerIssueIntent(deps, SPACE, "OPS-3"), 404), /not in a team this space is bound to/);
  await refusal(trackerIssueIntent(unbound.deps, SPACE, "ENG-12"), 400);
});

test("delivery comments on the issue; merge comments again and moves it to its completed state", async () => {
  const { deps, calls } = fake({ bound: { kind: "linear", teams: [{ id: "t1", key: "ENG", name: "Engineering" }] } });
  const delivery: DeliveryRecord = {
    units: [],
    pullRequests: [{ id: "7", unitIds: [], head: "aidlc/fix-slug-abc123", url: "https://github.com/acme/app/pull/7", number: 7, host: "github" }],
    files: [],
    environments: [],
    branch: { repository: "app", name: "aidlc/fix-slug-abc123", base: "main", head: null, files: [] },
  };
  const tracker = { kind: "linear" as const, key: "ENG-12", id: "uuid-1", url: "https://linear.app/acme/issue/ENG-12" };
  const first = await syncTracker(deps, { spaceId: SPACE, tracker, runId: "run_1", delivery, merged: false, webUrl: "https://caidlc.example/" });
  assert.deepEqual(first, { commented: true, completedAs: null });
  assert.equal(calls.comments[0]?.id, "uuid-1");
  assert.match(calls.comments[0]?.body ?? "", /Intent: https:\/\/caidlc\.example\/intents\/run_1/);
  assert.match(calls.comments[0]?.body ?? "", /Pull request #7: https:\/\/github\.com\/acme\/app\/pull\/7/);
  assert.deepEqual(calls.completed, []);
  const merged = await syncTracker(deps, { spaceId: SPACE, tracker, runId: "run_1", delivery, merged: true, webUrl: "https://caidlc.example" });
  assert.deepEqual(merged, { commented: true, completedAs: "Done" });
  assert.match(calls.comments[1]?.body ?? "", /^Every pull request for this intent has merged\./);
  assert.deepEqual(calls.completed, ["uuid-1"]);
});
