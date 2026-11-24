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
