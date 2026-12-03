import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { CatalogConflict, CatalogError, PLAN_REPOSITORY, stagesForScope, type SystemBaseline } from "@caidlc/core";
import { Pool } from "pg";
import { PostgresCatalog } from "./postgres-catalog.js";

function databaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    return readFileSync(new URL("../../../.env", import.meta.url), "utf8")
      .split(/\r?\n/)
      .find((line) => line.startsWith("DATABASE_URL="))
      ?.slice("DATABASE_URL=".length);
  } catch {
    return undefined;
  }
}

const url = databaseUrl();
// Each run gets its own schema, so the shared catalog is never touched.
const schema = `catalog_test_${randomUUID().slice(0, 8)}`;
const A = "8b9a2a0e-1c1f-4f3b-9b7e-3f0e7a1c2d4e";
const B = "1f0e2d3c-4b5a-4968-8776-655443322110";
const admin = url ? new Pool({ connectionString: url, max: 1 }) : undefined;
const pool = url ? new Pool({ connectionString: url, max: 3, options: `-c search_path=${schema}` }) : undefined;

const baseline: SystemBaseline = {
  repository: PLAN_REPOSITORY,
  commit: "a".repeat(40),
  sourceDigest: `sha256:${"b".repeat(64)}`,
  blocks: [
    { type: "stage", id: "requirements", body: "# Requirements\n", sourcePath: "stages/requirements.md" },
    { type: "stage", id: "code-generation", body: "# Code generation\n", sourcePath: "stages/code-generation.md" },
    { type: "stage", id: "build-and-test", body: "# Build and test\n", sourcePath: "stages/build-and-test.md" },
    { type: "scope", id: "bugfix", body: "---\nname: Bugfix\n---\n", sourcePath: "scopes/bugfix.md" },
    { type: "scope", id: "feature", body: "---\nname: Feature\n---\n", sourcePath: "scopes/feature.md" },
    { type: "rule", id: "org-security", body: "Be safe.\n", sourcePath: "rules/org-security.md" },
    { type: "agent", id: "developer", body: "You write code.\n", sourcePath: "agents/developer.md" },
  ],
  phases: ["inception", "construction"],
  placements: [
    { stageId: "requirements", phaseId: "inception", position: 0, scopes: { bugfix: "SKIP", feature: "EXECUTE" } },
    { stageId: "code-generation", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE", feature: "EXECUTE" } },
    { stageId: "build-and-test", phaseId: "construction", position: 1, scopes: { bugfix: "EXECUTE", feature: "EXECUTE" } },
  ],
  scopeIds: ["bugfix", "feature"],
  ruleRefs: [{ layer: "org", ruleId: "org-security" }],
};

before(async () => {
  if (!admin || !pool) return;
  await admin.query(`create schema ${schema}`);
  await new PostgresCatalog(pool).migrate();
});

after(async () => {
  if (!admin || !pool) return;
  await pool.end();
  await admin.query(`drop schema ${schema} cascade`);
  await admin.end();
});

test("a fork shadows its SYSTEM block, a save pins the fork, and SYSTEM never changes", { skip: !pool }, async () => {
  const catalog = new PostgresCatalog(pool as Pool);
  const system = await catalog.seedSystemBaseline(baseline);
  assert.deepEqual(system, { owner: "SYSTEM", workflowId: "aidlc-v2", version: 1 });
  assert.deepEqual(await catalog.editBase(A, "aidlc-v2"), system);
  assert.equal((await catalog.getWorkflow(system))?.owner, "SYSTEM");

  // SYSTEM blocks stay read-only: an edit needs a fork first.
  await assert.rejects(catalog.saveBlock({ tenantId: A, type: "stage", id: "code-generation", body: "# Mine\n" }), CatalogError);
  await assert.rejects(catalog.forkBlock({ tenantId: A, type: "stage", id: "no-such-stage" }), CatalogError);

  const fork = await catalog.forkBlock({ tenantId: A, type: "stage", id: "code-generation", by: "admin@example.test" });
  assert.deepEqual(fork, { owner: A, type: "stage", id: "code-generation", version: 1 });
  assert.deepEqual(await catalog.forkBlock({ tenantId: A, type: "stage", id: "code-generation" }), fork, "forking twice returns the fork");
  assert.equal(await catalog.getBlock(fork), "# Code generation\n", "a fork starts from the SYSTEM body");

  const edited = await catalog.saveBlock({ tenantId: A, type: "stage", id: "code-generation", body: "# Code generation, our way\n", from: 1 });
  assert.equal(edited.version, 2);
  assert.deepEqual(await catalog.saveBlock({ tenantId: A, type: "stage", id: "code-generation", body: "# Code generation, our way\n" }), edited, "same bytes write nothing");
  await assert.rejects(catalog.saveBlock({ tenantId: A, type: "stage", id: "code-generation", body: "# Stale\n", from: 1 }), CatalogConflict);
  assert.equal(await catalog.getBlock({ owner: "SYSTEM", type: "stage", id: "code-generation", version: 1 }), "# Code generation\n");

  const systemHeads = await catalog.resolveBlocks("SYSTEM");
  assert.equal(systemHeads.find((head) => head.id === "code-generation")?.owner, "SYSTEM", "the SYSTEM workflow never sees forks");
  const defaultHeads = await catalog.resolveBlocks(A);
  assert.deepEqual(
    defaultHeads.find((head) => head.id === "code-generation"),
    { type: "stage", id: "code-generation", version: 2, sourcePath: "stages/code-generation.md", owner: A, basedOn: 1 },
  );
  assert.equal(defaultHeads.find((head) => head.id === "developer")?.owner, "SYSTEM", "an unforked block resolves to SYSTEM");

  // Move build-and-test ahead of code-generation, run requirements for bugfix too, and drop a scope key.
  const saved = await catalog.saveWorkflow(
    A,
    {
      parent: system,
      phases: ["inception", "construction"],
      placements: [
        { stageId: "requirements", phaseId: "inception", position: 0, scopes: { bugfix: "EXECUTE", feature: "EXECUTE" } },
        { stageId: "code-generation", phaseId: "construction", position: 5, scopes: { bugfix: "EXECUTE" } },
        { stageId: "build-and-test", phaseId: "construction", position: 2, scopes: { bugfix: "EXECUTE", feature: "EXECUTE" } },
      ],
      scopeIds: ["bugfix", "feature"],
      ruleRefs: [{ layer: "org", ruleId: "org-security" }],
      note: "Tests first",
    },
    "admin@example.test",
  );
  assert.deepEqual(saved, { owner: A, workflowId: "aidlc-v2", version: 1 });
  const version = await catalog.getWorkflow(saved);
  assert.equal(version?.owner, A);
  if (version?.owner === A) {
    assert.deepEqual(version.parent, system);
    assert.equal(version.savedBy, "admin@example.test");
    assert.equal(version.note, "Tests first");
  }
  const composition = await catalog.getComposition(saved);
  assert.ok(composition);
  const byStage = new Map(composition.placements.map((placement) => [placement.stageId, placement]));
  assert.deepEqual(
    { owner: byStage.get("code-generation")?.blockOwner, version: byStage.get("code-generation")?.blockVersion, position: byStage.get("code-generation")?.position },
    { owner: A, version: 2, position: 1 },
  );
  assert.equal(byStage.get("build-and-test")?.blockOwner, "SYSTEM");
  assert.equal(byStage.get("build-and-test")?.position, 0);
  assert.equal(byStage.get("code-generation")?.scopes.feature, "SKIP", "a scope left out is stored as SKIP");
  assert.deepEqual(stagesForScope(composition, "bugfix").map((placement) => placement.stageId), ["requirements", "build-and-test", "code-generation"]);

  // The SYSTEM version is unchanged, and a save from a stale parent is refused.
  const original = await catalog.getComposition(system);
  assert.deepEqual(stagesForScope(original!, "bugfix").map((placement) => placement.stageId), ["code-generation", "build-and-test"]);
  assert.deepEqual(await catalog.editBase(A, "aidlc-v2"), saved);
  await assert.rejects(
    catalog.saveWorkflow(A, { parent: system, phases: ["construction"], placements: [{ stageId: "code-generation", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE" } }], scopeIds: ["bugfix"] }),
    (error: unknown) => error instanceof CatalogConflict && error.latest === 1,
  );
  await assert.rejects(
    catalog.saveWorkflow(A, { parent: saved, phases: ["construction"], placements: [{ stageId: "deploy", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE" } }], scopeIds: ["bugfix"] }),
    CatalogError,
  );

  // A later edit of the fork does not change the saved version; reverting writes the SYSTEM bytes again.
  const reverted = await catalog.revertBlock({ tenantId: A, type: "stage", id: "code-generation" });
  assert.equal(reverted.version, 3);
  assert.equal(await catalog.getBlock(reverted), "# Code generation\n");
  assert.equal((await catalog.getComposition(saved))?.placements.find((placement) => placement.stageId === "code-generation")?.blockVersion, 2);

  const second = await catalog.saveWorkflow(A, { parent: saved, phases: ["construction"], placements: [{ stageId: "code-generation", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE" } }], scopeIds: ["bugfix"] });
  assert.equal(second.version, 2);
  assert.deepEqual((await catalog.listWorkflows(A, "aidlc-v2")).map((item) => [item.version, item.latest]), [[2, true], [1, false]]);
  assert.deepEqual(await catalog.latestPin(A, "aidlc-v2"), second);

  // Another tenant sees none of it: SYSTEM blocks, SYSTEM as its edit base, and no saved versions.
  assert.equal((await catalog.resolveBlocks(B)).find((head) => head.id === "code-generation")?.owner, "SYSTEM");
  assert.deepEqual(await catalog.editBase(B, "aidlc-v2"), system);
  assert.deepEqual(await catalog.listWorkflows(B, "aidlc-v2"), []);
  await assert.rejects(
    catalog.saveWorkflow(B, { parent: second, phases: ["construction"], placements: [{ stageId: "code-generation", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE" } }], scopeIds: ["bugfix"] }),
    CatalogConflict,
  );
  const theirs = await catalog.saveWorkflow(B, { parent: system, phases: ["construction"], placements: [{ stageId: "code-generation", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE" } }], scopeIds: ["bugfix"] });
  assert.deepEqual(theirs, { owner: B, workflowId: "aidlc-v2", version: 1 });
  assert.equal((await catalog.getComposition(theirs))?.placements[0]?.blockOwner, "SYSTEM", "B's save pins SYSTEM, not A's fork");
  await assert.rejects(catalog.forkBlock({ tenantId: "SYSTEM", type: "stage", id: "requirements" }), /never edited/);

  // Re-importing the same baseline leaves forks and saved versions as they are.
  assert.deepEqual(await catalog.seedSystemBaseline(baseline), system);
  assert.equal((await catalog.resolveBlocks(A)).find((head) => head.id === "code-generation")?.version, 3);
});

test("a draft that names a phase it lacks, an unknown scope, or a stage twice is refused before any write", { skip: !pool }, async () => {
  const catalog = new PostgresCatalog(pool as Pool);
  const parent = (await catalog.editBase(A, "aidlc-v2"))!;
  const placement = { stageId: "code-generation", phaseId: "construction" as const, position: 0, scopes: { bugfix: "EXECUTE" as const } };
  await assert.rejects(catalog.saveWorkflow(A, { parent, phases: ["inception"], placements: [placement], scopeIds: ["bugfix"] }), /which the workflow does not have/);
  await assert.rejects(catalog.saveWorkflow(A, { parent, phases: ["construction"], placements: [{ ...placement, scopes: { hotfix: "EXECUTE" } }], scopeIds: ["bugfix"] }), /unknown scope hotfix/);
  await assert.rejects(catalog.saveWorkflow(A, { parent, phases: ["construction"], placements: [placement, placement], scopeIds: ["bugfix"] }), /placed twice/);
  assert.deepEqual(await catalog.editBase(A, "aidlc-v2"), parent);
});

test("slice 48: a tenant starts a workflow blank or forked, lists it, saves it, and deletes it", { skip: !pool }, async () => {
  const catalog = new PostgresCatalog(pool as Pool);
  const system = (await catalog.latestPin("SYSTEM", "aidlc-v2"))!;
  // A tenant's own id has no SYSTEM version to fall back to.
  assert.equal(await catalog.editBase(A, "release-train"), undefined);

  const forked = await catalog.createWorkflow({ tenantId: A, workflowId: "release-train", from: system, by: "Ada" });
  assert.deepEqual(forked, { owner: A, workflowId: "release-train", version: 1 });
  const copy = (await catalog.getComposition(forked))!;
  const source = (await catalog.getComposition(system))!;
  assert.deepEqual(copy.placements.map((p) => [p.stageId, p.phaseId, p.position, p.scopes]), source.placements.map((p) => [p.stageId, p.phaseId, p.position, p.scopes]));
  assert.deepEqual(copy.ruleRefs, source.ruleRefs);
  assert.deepEqual(await catalog.editBase(A, "release-train"), forked);

  const blank = await catalog.createWorkflow({ tenantId: A, workflowId: "spike", from: null });
  const empty = (await catalog.getComposition(blank))!;
  assert.deepEqual(empty.phases.map((phase) => phase.phaseId), ["initialization", "ideation", "inception", "construction", "operation"]);
  assert.equal(empty.placements.length, 0);
  assert.deepEqual(empty.scopeIds, source.scopeIds);

  // A blank workflow takes stages by saving from its own base.
  const saved = await catalog.saveWorkflow(A, {
    workflowId: "spike",
    parent: blank,
    phases: ["construction"],
    placements: [{ stageId: "code-generation", phaseId: "construction", position: 0, scopes: { bugfix: "EXECUTE" } }],
    scopeIds: ["bugfix", "feature"],
  });
  assert.deepEqual(saved, { owner: A, workflowId: "spike", version: 2 });

  const heads = await catalog.listWorkflowHeads(A);
  assert.deepEqual(heads.map((head) => [head.workflowId, head.owner === "SYSTEM" ? "SYSTEM" : "A", head.latest, head.started]).slice(0, 1), [["aidlc-v2", "SYSTEM", system.version, null]]);
  const spike = heads.find((head) => head.workflowId === "spike")!;
  assert.deepEqual([spike.latest, spike.versions, spike.started, spike.origin], [2, 2, "blank", null]);
  assert.deepEqual(heads.find((head) => head.workflowId === "release-train")?.origin, system);
  // Another tenant sees neither.
  assert.equal((await catalog.listWorkflowHeads(B)).some((head) => head.workflowId === "spike"), false);

  // Ids: kebab-case, not SYSTEM's, not one already used.
  await assert.rejects(catalog.createWorkflow({ tenantId: A, workflowId: "Release_Train", from: null }), /kebab-case/);
  await assert.rejects(catalog.createWorkflow({ tenantId: A, workflowId: "aidlc-v2", from: null }), /SYSTEM workflow's id/);
  await assert.rejects(catalog.createWorkflow({ tenantId: A, workflowId: "spike", from: null }), /already a workflow spike/);
  // Another tenant's version cannot be forked.
  await assert.rejects(catalog.createWorkflow({ tenantId: B, workflowId: "copied", from: saved }), /another tenant/);

  // Delete hides the workflow; its versions stay for runs, and its id is not reused.
  await catalog.deleteWorkflow({ tenantId: A, workflowId: "spike" });
  assert.equal((await catalog.listWorkflowHeads(A)).some((head) => head.workflowId === "spike"), false);
  assert.equal(await catalog.editBase(A, "spike"), undefined);
  assert.ok(await catalog.getComposition(saved));
  await assert.rejects(catalog.createWorkflow({ tenantId: A, workflowId: "spike", from: null }), /deleted workflow/);
  await assert.rejects(catalog.deleteWorkflow({ tenantId: A, workflowId: "aidlc-v2" }), /SYSTEM workflow/);
  await assert.rejects(catalog.deleteWorkflow({ tenantId: B, workflowId: "release-train" }), /no workflow release-train/);
});

test("slice 49: a tenant creates a block from scratch, edits it, and places a new stage", { skip: !pool }, async () => {
  const catalog = new PostgresCatalog(pool as Pool);
  const created = await catalog.createBlock({ tenantId: A, type: "stage", id: "contract-tests", body: "---\nslug: contract-tests\nphase: construction\n---\n# Contract tests\n", by: "Ada" });
  assert.deepEqual(created, { owner: A, type: "stage", id: "contract-tests", version: 1 });
  const head = (await catalog.resolveBlocks(A)).find((block) => block.type === "stage" && block.id === "contract-tests");
  assert.deepEqual([head?.owner, head?.basedOn, head?.sourcePath], [A, null, "tenant/stages/contract-tests.md"]);
  // Another tenant does not see it.
  assert.equal((await catalog.resolveBlocks(B)).some((block) => block.id === "contract-tests"), false);
  // It edits like a fork, and has nothing to revert to.
  const edited = await catalog.saveBlock({ tenantId: A, type: "stage", id: "contract-tests", body: "---\nslug: contract-tests\nphase: construction\n---\n# Contract tests v2\n", from: 1 });
  assert.equal(edited.version, 2);
  await assert.rejects(catalog.revertBlock({ tenantId: A, type: "stage", id: "contract-tests" }), /no SYSTEM stage block contract-tests/);
  // A save places it like any stage, pinned to the tenant's version.
  await catalog.createWorkflow({ tenantId: A, workflowId: "contracts", from: null });
  const pin = await catalog.saveWorkflow(A, {
    workflowId: "contracts",
    parent: { owner: A, workflowId: "contracts", version: 1 },
    phases: ["construction"],
    placements: [{ stageId: "contract-tests", phaseId: "construction", position: 0, scopes: { feature: "EXECUTE" } }],
    scopeIds: ["bugfix", "feature"],
  });
  const placed = (await catalog.getComposition(pin))?.placements[0];
  assert.deepEqual([placed?.blockOwner, placed?.blockVersion], [A, 2]);
  // Ids SYSTEM or the tenant has are refused; ids are kebab-case.
  await assert.rejects(catalog.createBlock({ tenantId: A, type: "stage", id: "code-generation", body: "x" }), /SYSTEM already has a stage code-generation/);
  await assert.rejects(catalog.createBlock({ tenantId: A, type: "stage", id: "contract-tests", body: "x" }), /already has a stage contract-tests/);
  await assert.rejects(catalog.createBlock({ tenantId: A, type: "agent", id: "Bad Id", body: "x" }), /kebab-case/);
});

test("slice 50: a version keeps custom phases, their order and names, and a fork copies them", { skip: !pool }, async () => {
  const catalog = new PostgresCatalog(pool as Pool);
  const start = await catalog.createWorkflow({ tenantId: A, workflowId: "phased", from: null });
  const saved = await catalog.saveWorkflow(A, {
    workflowId: "phased",
    parent: start,
    phases: ["discovery", "construction", "security-review"],
    phaseNames: { discovery: "Discovery & framing", "security-review": "Security review" },
    placements: [{ stageId: "build-and-test", phaseId: "security-review", position: 0, scopes: { feature: "EXECUTE" } }],
    scopeIds: ["bugfix", "feature"],
  });
  const phases = (await catalog.getComposition(saved))!.phases;
  assert.deepEqual(phases.map((phase) => [phase.phaseId, phase.position, phase.name]), [
    ["discovery", 0, "Discovery & framing"],
    ["construction", 1, null],
    ["security-review", 2, "Security review"],
  ]);
  const fork = await catalog.createWorkflow({ tenantId: A, workflowId: "phased-copy", from: saved });
  assert.deepEqual((await catalog.getComposition(fork))!.phases.map((phase) => phase.name), ["Discovery & framing", null, "Security review"]);
});
