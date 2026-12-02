import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_TOTAL_BYTES, attachmentBytes, attachmentSchema, attachmentsSchema, draftProblems, intentSettingsLines, scopeDepth } from "./draft.js";
import { intentInputSchema } from "./event.js";
import { assembleStagePrompt } from "./stage-prompt.js";

const scope = (id: string) => readFileSync(new URL(`../../../vendor/aidlc-workflows/core/scopes/aidlc-${id}.md`, import.meta.url), "utf8");

test("depth defaults come from the pinned scopes", () => {
  assert.equal(scopeDepth(scope("bugfix")), "Minimal");
  assert.equal(scopeDepth(scope("feature")), "Standard");
  assert.equal(scopeDepth(scope("enterprise")), "Comprehensive");
  assert.equal(scopeDepth("---\nname: x\n---\n"), "Standard");
});

test("a draft starts only with text, a scope, and at least one stage on", () => {
  assert.deepEqual(draftProblems({ text: "Fix slugify", scopeId: "bugfix", status: "DRAFT", cli: "claude" }, 9, 2), []);
  assert.deepEqual(draftProblems({ text: " ", scopeId: null, status: "DRAFT", cli: null }, 0, 0), ["Describe the intent.", "Pick a scope.", "Choose an agent CLI."]);
  assert.deepEqual(draftProblems({ text: "x", scopeId: "bugfix", status: "DRAFT", cli: "codex" }, 3, 3), ["Leave at least one stage on."]);
  assert.match(draftProblems({ text: "x", scopeId: "bugfix", status: "STARTED", cli: "claude" }, 3, 0)[0] ?? "", /already started/);
});

test("attachment names stay inside the attachments folder", () => {
  assert.equal(attachmentSchema.parse({ name: "spec v2.md", body: "x" }).name, "spec v2.md");
  for (const name of ["../x", "a/b.md", ".env", ""]) {
    assert.equal(attachmentSchema.safeParse({ name, body: "" }).success, false, name);
  }
});

test("a CLI start carries no compose settings; a composed start carries them into the prompt", () => {
  const cli = intentInputSchema.parse({ sessionId: "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c", text: "x", spaceId: "6f1d1b3e-7a52-4a1c-9d7e-2b8c4e1f0a11" });
  assert.deepEqual([cli.skipStages, cli.attachments, cli.depth], [[], [], undefined]);
  assert.deepEqual(intentSettingsLines({}), []);
  const prompt = assembleStagePrompt({
    stageId: "build-and-test",
    scopeId: "feature",
    intentText: "Add slug options",
    stageBody: "---\nslug: build-and-test\n---\n# Build and test",
    leadAgent: null,
    supportAgents: [],
    rules: [],
    settings: { depth: "Comprehensive", testStrategy: "Standard", attachments: [{ name: "notes.md" }] },
  });
  assert.match(prompt, /## Intent settings\n\n- Depth: Comprehensive\.[^\n]*\n- Test Strategy: Standard\.[^\n]*\n- The person attached a file[^\n]*`\.caidlc\/attachments\/`: `notes\.md`/);
});

test("attachments meet the sample's limits: 50 files, 5 MB each, 25 MB together, by reference (slice 45)", () => {
  const digest = "a".repeat(64);
  const file = (n: number, size = 1024) => ({ name: `f${n}.txt`, digest, size });
  assert.equal(attachmentsSchema.safeParse(Array.from({ length: 50 }, (_, n) => file(n))).success, true);
  assert.equal(attachmentsSchema.safeParse(Array.from({ length: 51 }, (_, n) => file(n))).success, false);
  assert.equal(attachmentSchema.safeParse(file(1, MAX_ATTACHMENT_BYTES + 1)).success, false);
  // Five files of 5 MB fit; a sixth byte past 25 MB does not.
  const five = Array.from({ length: 5 }, (_, n) => file(n, MAX_ATTACHMENT_BYTES));
  assert.equal(attachmentsSchema.safeParse(five).success, true);
  assert.equal(attachmentsSchema.safeParse([...five, file(9, 1)]).success, false);
  assert.equal(MAX_ATTACHMENTS_TOTAL_BYTES, 25 * 1024 * 1024);
  // Names differ; an attachment carries its text or a reference to it.
  assert.equal(attachmentsSchema.safeParse([file(1), file(1)]).success, false);
  assert.equal(attachmentSchema.safeParse({ name: "x.txt" }).success, false);
  assert.equal(attachmentSchema.safeParse({ name: "x.txt", body: "legacy" }).success, true);
  assert.equal(attachmentBytes({ body: "héllo" }), 6);
  assert.equal(attachmentBytes({ size: 10, body: "x" }), 10);
});

test("the prompt says which attachments are text extracted from documents (slice 45)", () => {
  const lines = intentSettingsLines({ attachments: [{ name: "spec.pdf.txt", from: "pdf" }, { name: "notes.md" }] }).join("\n");
  assert.match(lines, /`spec\.pdf\.txt` \(text extracted from a PDF\), `notes\.md`/);
});
