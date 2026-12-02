import assert from "node:assert/strict";
import test from "node:test";
import { membershipLabel, normalizeDraft, openedBody, overlayBlocks, scopeMembership, workflowDraftSchema } from "./catalog.js";

test("a default workflow sees its forks over SYSTEM blocks; the SYSTEM workflow sees SYSTEM only", () => {
  const system = [
    { type: "stage" as const, id: "code-generation", version: 3, sourcePath: "stages/code-generation.md" },
    { type: "agent" as const, id: "developer", version: 1, sourcePath: "agents/developer.md" },
  ];
  const forks = [{ type: "stage" as const, id: "code-generation", version: 2, sourcePath: "stages/code-generation.md", basedOn: 3 }];
  assert.deepEqual(
    overlayBlocks("8b9a2a0e-1c1f-4f3b-9b7e-3f0e7a1c2d4e", system, forks).map((head) => [head.id, head.owner, head.version, head.basedOn]),
    [
      ["developer", "SYSTEM", 1, null],
      ["code-generation", "8b9a2a0e-1c1f-4f3b-9b7e-3f0e7a1c2d4e", 2, 3],
    ],
  );
  assert.deepEqual(overlayBlocks("SYSTEM", system, forks).map((head) => head.owner), ["SYSTEM", "SYSTEM"]);
});

test("a saved draft is renumbered within each phase and every scope gets a membership", () => {
  const draft = workflowDraftSchema.parse({
    parent: { owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 },
    phases: ["inception", "construction"],
    placements: [
      { stageId: "build-and-test", phaseId: "construction", position: 9, scopes: { bugfix: "EXECUTE" } },
      { stageId: "code-generation", phaseId: "construction", position: 4, scopes: { bugfix: "EXECUTE", feature: "SKIP" } },
      { stageId: "requirements", phaseId: "inception", position: 7, scopes: {} },
    ],
    scopeIds: ["bugfix", "feature"],
  });
  assert.equal(draft.workflowId, "aidlc-v2");
  assert.deepEqual(normalizeDraft(draft).placements, [
    { stageId: "requirements", phaseId: "inception", position: 0, scopes: { bugfix: "SKIP", feature: "SKIP" } },
    { stageId: "code-generation", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE", feature: "SKIP" } },
    { stageId: "build-and-test", phaseId: "construction", position: 1, scopes: { bugfix: "EXECUTE", feature: "SKIP" } },
  ]);
  const refused = workflowDraftSchema.safeParse({
    parent: { owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 },
    phases: ["construction", "construction"],
    placements: [{ stageId: "x", phaseId: "construction", position: 0, scopes: {} }],
    scopeIds: ["bugfix"],
    ruleRefs: [{ layer: "org", ruleId: "r" }, { layer: "org", ruleId: "r" }],
  });
  assert.equal(refused.success, false);
  assert.deepEqual(refused.error?.issues.map((issue) => issue.message).sort(), ["A phase appears twice", "Rule r is on the org layer twice"]);
});

test("EXECUTE and SKIP placements are not labeled Missing", () => {
  assert.equal(scopeMembership({ bugfix: "EXECUTE" }, "bugfix"), "EXECUTE");
  assert.equal(membershipLabel(scopeMembership({ bugfix: "EXECUTE" }, "bugfix")), "EXECUTE");
  assert.equal(scopeMembership({ bugfix: "SKIP", feature: "EXECUTE" }, "bugfix"), "SKIP");
  assert.equal(membershipLabel("SKIP"), "SKIP");
  assert.equal(scopeMembership({ bugfix: "EXECUTE" }, "feature"), "missing");
  assert.equal(membershipLabel("missing"), "Missing");
});

test("a stored template body opens and an empty body does not", () => {
  const body = "## What AI-DLC does for you\n\n## Where things live\n";
  assert.equal(openedBody(body), body);
  assert.equal(openedBody(undefined), undefined);
  assert.equal(openedBody(""), undefined);
});

test("a space's workflow choice resolves to the baseline, its tenant's latest saved version, or its pin", async () => {
  const { chooseWorkflow, parseSpaceWorkflow, workflowVisibleTo } = await import("./catalog.js");
  const tenant = "8b9a2a0e-1c1f-4f3b-9b7e-3f0e7a1c2d4e";
  const other = "1f0e2d3c-4b5a-4968-8776-655443322110";
  const system = { owner: "SYSTEM" as const, workflowId: "aidlc-v2", version: 1 };
  const saved = { owner: tenant, workflowId: "aidlc-v2", version: 3 };
  const asked: string[] = [];
  const catalog = {
    latestPin: async () => system,
    editBase: async (tenantId: string) => {
      asked.push(tenantId);
      return saved;
    },
    getWorkflow: async (pin: { owner: string; version: number }) => (pin.owner !== "SYSTEM" && pin.version <= 3 ? ({} as never) : undefined),
  };
  assert.deepEqual(parseSpaceWorkflow(null), { mode: "baseline" });
  assert.deepEqual(parseSpaceWorkflow({ mode: "pinned" }), { mode: "baseline" });
  assert.deepEqual(await chooseWorkflow({ mode: "baseline" }, catalog, tenant), system);
  assert.deepEqual(await chooseWorkflow({ mode: "latest" }, catalog, tenant), saved);
  assert.deepEqual(asked, [tenant]);
  assert.deepEqual(await chooseWorkflow({ mode: "pinned", pin: { ...saved, version: 2 } }, catalog, tenant), { ...saved, version: 2 });
  assert.equal(await chooseWorkflow({ mode: "pinned", pin: { ...saved, version: 9 } }, catalog, tenant), undefined);
  // Another tenant's saved version is never chosen, even when the catalog holds it.
  assert.equal(await chooseWorkflow({ mode: "pinned", pin: { ...saved, owner: other, version: 2 } }, catalog, tenant), undefined);
  // Slice 48: latest names one of the tenant's workflows; absent, aidlc-v2.
  const named: string[] = [];
  const byId = { ...catalog, editBase: async (_tenantId: string, workflowId: string) => (named.push(workflowId), { ...saved, workflowId }) };
  assert.deepEqual(await chooseWorkflow({ mode: "latest", workflowId: "release-train" }, byId, tenant), { ...saved, workflowId: "release-train" });
  await chooseWorkflow({ mode: "latest" }, byId, tenant);
  assert.deepEqual(named, ["release-train", "aidlc-v2"]);
  assert.deepEqual(parseSpaceWorkflow({ mode: "latest", workflowId: "Not Valid" }), { mode: "baseline" });
  assert.equal(workflowVisibleTo(system, tenant), true);
  assert.equal(workflowVisibleTo({ owner: other }, tenant), false);
});
