import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { PLAN_REPOSITORY } from "@caidlc/core";
import { loadPlan, vendoredPlanRoot } from "./load.js";

const commit = "1ae04544090b6aff82c784af350a07ad485ccae2";

test("vendored core is the pinned aidlc-workflows plan", () => {
  const plan = loadPlan(vendoredPlanRoot());
  assert.equal(plan.repository, PLAN_REPOSITORY);
  assert.equal(plan.commit, commit);
  assert.equal(plan.files.length, 139);
  const stateInit = plan.files.find(
    (file) => file.path === "core/aidlc-common/stages/initialization/state-init.md",
  );
  assert.ok(stateInit);
  assert.match(stateInit.body, /^---\r?\nslug: state-init\r?\n/);
  assert.equal(loadPlan(vendoredPlanRoot()).digest, plan.digest);
});

test("a file outside the aidlc-workflows core plan is refused", () => {
  const root = mkdtempSync(join(tmpdir(), "caidlc-plan-"));
  try {
    mkdirSync(join(root, "core", "aidlc-common", "stages", "initialization"), { recursive: true });
    mkdirSync(join(root, "core", "scopes"), { recursive: true });
    writeFileSync(join(root, "pin.json"), JSON.stringify({ repository: PLAN_REPOSITORY, commit }));
    writeFileSync(join(root, "core", "aidlc-common", "stages", "initialization", "state-init.md"), "---\n");
    writeFileSync(join(root, "core", "scopes", "aidlc-mvp.md"), "---\n");
    writeFileSync(join(root, "core", "aidlc-common", "stages", "initialization", "notes.txt"), "no");
    assert.throws(() => loadPlan(root), /outside the aidlc-workflows core plan/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
