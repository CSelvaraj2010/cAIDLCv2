import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { scopeCeremony } from "./pause.js";
import { blockTemplate, newBlockIdSchema, readStageFields, stageHumanValidation, stagePrompt, writeStageFields } from "./stage-block.js";
import { stageHeader } from "./stage-prompt.js";

// Slice 49: blocks from scratch and the stage editor.

const vendored = readFileSync(new URL("../../../vendor/aidlc-workflows/core/aidlc-common/stages/construction/code-generation.md", import.meta.url), "utf8");

test("a vendored stage reads into the editor's fields", () => {
  const fields = readStageFields(vendored);
  assert.equal(fields.phase, "construction");
  assert.equal(fields.execution, "ALWAYS");
  assert.equal(fields.leadAgent, "aidlc-developer-agent");
  assert.deepEqual(fields.supportAgents, []);
  assert.equal(fields.reviewer, "aidlc-architecture-reviewer-agent");
  assert.equal(fields.reviewerMaxIterations, 2);
  assert.deepEqual(fields.produces, ["code-generation-plan", "unit-test-instructions", "code-summary", "traceability"]);
  assert.deepEqual(fields.consumes.at(-1), { artifact: "requirements", required: true });
  assert.ok(fields.requiresStage.includes("units-generation"));
  assert.deepEqual(fields.sensors, ["required-sections", "traceability"]);
  assert.equal(fields.humanValidation, true);
});

test("writing the same fields back keeps the body byte for byte where nothing changed", () => {
  const fields = readStageFields(vendored);
  assert.equal(writeStageFields(vendored, "code-generation", fields), vendored.replace(/\r\n/g, "\n"));
});

test("an edit changes only the keys it names, and human validation off is written and read", () => {
  const fields = readStageFields(vendored);
  const edited = writeStageFields(vendored, "code-generation", { ...fields, reviewer: null, sensors: [], humanValidation: false, supportAgents: ["aidlc-qa-agent"] });
  const again = readStageFields(edited);
  assert.equal(again.reviewer, null);
  assert.equal(again.reviewerMaxIterations, null);
  assert.deepEqual(again.sensors, []);
  assert.deepEqual(again.supportAgents, ["aidlc-qa-agent"]);
  assert.equal(stageHumanValidation(edited), false);
  assert.match(edited, /\nfor_each: unit-of-work\n/);
  assert.match(edited, /\ninputs: ALL prior design artifacts for this unit\n/);
  assert.equal(stagePrompt(edited), stagePrompt(vendored));
  // What prompt assembly reads stays readable.
  assert.deepEqual(stageHeader(edited).supportAgents, ["aidlc-qa-agent"]);
});

test("new blocks start from a template their readers accept", () => {
  const stage = blockTemplate("stage", "contract-tests", { scopes: ["feature"] });
  assert.equal(readStageFields(stage).phase, "construction");
  assert.deepEqual(readStageFields(stage).scopes, ["feature"]);
  assert.match(stage, /^---\nslug: contract-tests\n/);
  assert.match(stagePrompt(stage), /^# Contract tests/);
  assert.equal(scopeCeremony(blockTemplate("scope", "hardening")).stageApproval, true);
  assert.match(blockTemplate("sensor", "license-check"), /\nid: license-check\n[\s\S]*default_severity: advisory/);
  assert.equal(newBlockIdSchema.safeParse("Contract_Tests").success, false);
  assert.equal(newBlockIdSchema.safeParse("contract-tests").success, true);
});

test("a prompt edit replaces the body after the front matter", () => {
  const stage = blockTemplate("stage", "x-stage");
  const edited = writeStageFields(stage, "x-stage", readStageFields(stage), "# New\n\nDo it.");
  assert.equal(stagePrompt(edited), "# New\n\nDo it.\n");
});
