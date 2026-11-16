import assert from "node:assert/strict";
import test from "node:test";
import { diaryStageIdSchema, memoryFiles, memoryWriteFileSchema, memoryWriteSchema } from "./index.js";

const write = {
  spaceId: "11111111-1111-4111-8111-111111111111",
  file: "team.md" as const,
  body: "We merge to main.\n",
  intentId: "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c",
  executionId: "run_1",
  stageInstanceId: "run_1:requirements-analysis",
};

test("memory is the three practice files", () => {
  assert.deepEqual(memoryFiles, ["org.md", "team.md", "project.md"]);
  const document = memoryWriteSchema.parse(write);
  assert.equal(document.file, "team.md");
  assert.equal(memoryWriteFileSchema.safeParse("project.md").success, true);
  assert.equal(memoryWriteFileSchema.safeParse("org.md").success, false);
  assert.equal(memoryWriteSchema.safeParse({ ...write, body: "" }).success, false);
});

test("a stage diary is keyed by the stage slug", () => {
  assert.equal(diaryStageIdSchema.safeParse("reverse-engineering").success, true);
  assert.equal(diaryStageIdSchema.safeParse("../secret").success, false);
  assert.equal(diaryStageIdSchema.safeParse("Requirements").success, false);
  assert.equal(diaryStageIdSchema.safeParse("inception/reverse-engineering").success, false);
});
