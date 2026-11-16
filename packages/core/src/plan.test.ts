import assert from "node:assert/strict";
import test from "node:test";
import {
  PLAN_REPOSITORY,
  planDigest,
  planPinSchema,
  stagesForScope,
  workflowCompositionSchema,
  workflowPinSchema,
} from "./index.js";

const commit = "1ae04544090b6aff82c784af350a07ad485ccae2";

test("plan digest follows the file bytes", () => {
  const files = [
    { path: "core/scopes/aidlc-mvp.md", body: "b" },
    { path: "core/aidlc-common/stages/initialization/state-init.md", body: "a" },
  ];
  const forward = planDigest(files);
  const reversed = planDigest([...files].reverse());
  assert.equal(forward, reversed);
  assert.notEqual(forward, planDigest([{ path: files[0]!.path, body: "c" }]));
});

test("plan pin rejects a digest that does not match the files", () => {
  const parsed = planPinSchema.safeParse({
    repository: PLAN_REPOSITORY,
    commit,
    digest: `sha256:${"0".repeat(64)}`,
    files: [{ path: "core/scopes/aidlc-mvp.md", body: "---\n" }],
  });
  assert.equal(parsed.success, false);
});

test("stagesForScope keeps EXECUTE placements in phase order", () => {
  const composition = workflowCompositionSchema.parse({
    pin: { owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 },
    phases: [
      { phaseId: "initialization", position: 0 },
      { phaseId: "construction", position: 1 },
    ],
    placements: [
      {
        stageId: "later",
        phaseId: "construction",
        position: 0,
        scopes: { bugfix: "EXECUTE" },
      },
      {
        stageId: "skip-me",
        phaseId: "initialization",
        position: 1,
        scopes: { bugfix: "SKIP" },
      },
      {
        stageId: "first",
        phaseId: "initialization",
        position: 0,
        scopes: { bugfix: "EXECUTE" },
      },
    ],
    scopeIds: ["bugfix"],
  });
  assert.deepEqual(composition.ruleRefs, []);
  assert.deepEqual(
    stagesForScope(composition, "bugfix").map((stage) => stage.stageId),
    ["first", "later"],
  );
  assert.throws(() => stagesForScope(composition, "feature"), /not on workflow/);
});

test("workflow pin is a version pointer", () => {
  const pin = workflowPinSchema.parse({ owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 });
  assert.equal(pin.version, 1);
  assert.equal("body" in pin, false);
  assert.equal("files" in pin, false);
});
