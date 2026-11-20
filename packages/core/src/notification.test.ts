import assert from "node:assert/strict";
import test from "node:test";
import { discussionRecipients, pauseNotice } from "./notification.js";

test("a message notifies mentioned members, then earlier participants, never its author, each once", () => {
  assert.deepEqual(discussionRecipients({ author: "ada", mentions: ["bo", "ada"], participants: ["ada", "bo", "cy", "cy"] }), [
    { personId: "bo", kind: "mention" },
    { personId: "cy", kind: "reply" },
  ]);
  assert.deepEqual(discussionRecipients({ author: "ada", mentions: [], participants: ["ada"] }), []);
});

test("a run's starter is told what kind of pause it is", () => {
  assert.equal(pauseNotice("plan-approval", null), "Your run is waiting for plan approval");
  assert.equal(pauseNotice("question", "requirements-analysis"), "The agent has a question on requirements-analysis");
  assert.equal(pauseNotice("stage-failed", "code-generation"), "A stage failed on code-generation; retry or skip it");
  assert.equal(pauseNotice("stage-approval", "build-and-test"), "Your run is waiting for approval on build-and-test");
});
