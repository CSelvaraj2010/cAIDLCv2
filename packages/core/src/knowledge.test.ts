import assert from "node:assert/strict";
import test from "node:test";
import { knowledgePathSchema, knowledgeWriteSchema } from "./index.js";

const write = {
  spaceId: "11111111-1111-4111-8111-111111111111",
  path: "aidlc-shared/glossary.md",
  body: "A term.\n",
  intentId: "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c",
  executionId: "run_1",
  stageInstanceId: "run_1:requirements-analysis",
};

test("domain knowledge is one markdown document", () => {
  const document = knowledgeWriteSchema.parse(write);
  assert.equal(document.path, "aidlc-shared/glossary.md");
  assert.equal(knowledgePathSchema.safeParse("glossary.md").success, true);
});

test("a knowledge path stays inside the space", () => {
  assert.equal(knowledgePathSchema.safeParse("../secret.md").success, false);
  assert.equal(knowledgePathSchema.safeParse("/etc/passwd.md").success, false);
  assert.equal(knowledgePathSchema.safeParse("notes.txt").success, false);
  assert.equal(knowledgePathSchema.safeParse("a/../../b.md").success, false);
  assert.equal(knowledgeWriteSchema.safeParse({ ...write, body: "" }).success, false);
});
