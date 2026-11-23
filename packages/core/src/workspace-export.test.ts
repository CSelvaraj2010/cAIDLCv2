import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import {
  aidlcStateFile,
  auditTrail,
  crc32,
  exportManifest,
  harnessLayouts,
  harnesses,
  isHarness,
  safeRepositoryUrl,
  safeZipPath,
  zipStore,
} from "./workspace-export.js";

/** Reads a stored ZIP back through its central directory, checking every CRC. */
function unzip(zip: Buffer): Map<string, string> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, "end of central directory");
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files = new Map<string, string>();
  for (let index = 0; index < count; index++) {
    assert.equal(zip.readUInt32LE(at), 0x02014b50);
    const crc = zip.readUInt32LE(at + 16);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    assert.equal(zip.readUInt32LE(local), 0x04034b50);
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(start, start + size);
    assert.equal(crc32(data), crc, name);
    files.set(name, data.toString("utf8"));
    at += 46 + nameLength;
  }
  return files;
}

test("crc32 matches the standard check value", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
});

test("a stored ZIP reads back whole, with UTF-8 names, and refuses unsafe or duplicate paths", () => {
  const zip = zipStore([
    { path: "aidlc-docs/aidlc-state.md", data: "# State\n" },
    { path: "/.claude/agents/../agents/produkt-ü.md", data: "agent ü" },
  ]);
  const files = unzip(zip);
  assert.deepEqual([...files.keys()], ["aidlc-docs/aidlc-state.md", ".claude/agents/agents/produkt-ü.md"]);
  assert.equal(files.get(".claude/agents/agents/produkt-ü.md"), "agent ü");
  assert.equal(safeZipPath("..\\..\\etc\\passwd"), "etc/passwd");
  assert.throws(() => safeZipPath("../.."), /Empty path/);
  assert.throws(() => zipStore([{ path: "a.md", data: "1" }, { path: "./a.md", data: "2" }]), /Duplicate/);
});

test("each harness names its own folders and root file", () => {
  assert.deepEqual([...harnesses], ["claude", "codex", "kiro-cli", "kiro-ide", "opencode"]);
  assert.equal(harnessLayouts.claude.rootFile, "CLAUDE.md");
  assert.equal(harnessLayouts["kiro-cli"].rulesDir, ".kiro/steering");
  assert.ok(isHarness("opencode"));
  assert.ok(!isHarness("cursor"));
});

test("aidlc-state.md follows upstream's sections and marks the continuation point", () => {
  const state = aidlcStateFile({
    intentText: "Fix slugify\nwith detail",
    scopeId: "bugfix",
    startedAt: "2026-11-22T10:00:00.000Z",
    depth: "minimal",
    testStrategy: null,
    phases: ["initialization", "inception", "construction"],
    stages: [
      { stageId: "workspace-scaffold", phaseId: "initialization", status: "SUCCEEDED", execute: true },
      { stageId: "requirements-analysis", phaseId: "inception", status: "AWAITING_APPROVAL", execute: true },
      { stageId: "user-stories", phaseId: "inception", status: "SKIPPED", execute: false, skipReason: "scope" },
      { stageId: "code-generation", phaseId: "construction", status: "PENDING", execute: true },
    ],
    runStatus: "WAITING",
    checkpoint: "current state",
    revisionCount: 1,
    exportedAt: "2026-11-22T11:00:00.000Z",
  });
  for (const heading of ["## Project Information", "## Scope Configuration", "## Phase Progress", "## Stage Progress", "## Continuation"]) {
    assert.ok(state.includes(heading), heading);
  }
  assert.match(state, /- \*\*Project\*\*: Fix slugify\n/);
  assert.match(state, /- \*\*State Version\*\*: 8/);
  assert.match(state, /- \*\*Stages to Skip\*\*: user-stories \(scope\)/);
  assert.match(state, /- \*\*Completed\*\*: 1/);
  assert.match(state, /- \*\*Initialization\*\*: Verified/);
  assert.match(state, /- \*\*Inception\*\*: Active/);
  assert.match(state, /- \*\*Construction\*\*: Pending/);
  assert.match(state, /- \[x\] workspace-scaffold — EXECUTE/);
  assert.match(state, /- \[S\] user-stories — SKIP: scope/);
  assert.match(state, /- \*\*Current Stage\*\*: requirements-analysis/);
});

test("the audit trail and manifest are what a reader can check", () => {
  const trail = auditTrail([
    { at: "t1", name: "WORKFLOW_STARTED", category: "Workflow Lifecycle", detail: "" },
    { at: "t2", name: "STAGE_STARTED", category: "Stage Lifecycle", detail: "requirements-analysis" },
  ]);
  assert.match(trail, /\*\*Timestamp\*\*: t1\n\*\*Event\*\*: WORKFLOW_STARTED/);
  assert.equal(trail.split("\n---\n").length, 2);
  const manifest = JSON.parse(exportManifest([{ path: "a.md", data: "abc" }], { runId: "run_1" }));
  assert.equal(manifest.runId, "run_1");
  assert.deepEqual(manifest.files, [{ path: "a.md", size: 3, sha256: createHash("sha256").update("abc").digest("hex") }]);
  assert.equal(safeRepositoryUrl("https://user:secret@github.com/acme/app.git"), "https://github.com/acme/app.git");
  assert.equal(safeRepositoryUrl("C:\\repos\\slugs"), "C:\\repos\\slugs");
});
