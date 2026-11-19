import assert from "node:assert/strict";
import test from "node:test";
import { mentionHandle, mentionRuns, mentionsIn, threadAnchorSchema, threadTitle } from "./discussion.js";

const members = [
  { personId: "p1", handle: mentionHandle("Ada.Lovelace@example.com"), name: "Ada" },
  { personId: "p2", handle: mentionHandle("bo@example.com"), name: "Bo" },
];

test("mentions are @handles of members, each once; emails and unknown handles are not mentions", () => {
  assert.equal(members[0]?.handle, "ada.lovelace");
  assert.deepEqual(mentionsIn("@bo and @ada.lovelace, then @bo again.", members), ["p2", "p1"]);
  assert.deepEqual(mentionsIn("mail bo@example.com or @nobody", members), []);
  assert.deepEqual(mentionsIn("(@Bo)", members), ["p2"]);
});

test("a message renders as text and mention runs", () => {
  assert.deepEqual(mentionRuns("Hi @bo, see @x.", members), [
    { text: "Hi " },
    { text: "@bo", mention: members[1] },
    { text: ", see @x." },
  ]);
});

test("an intent thread names nothing; any other thread names its item", () => {
  assert.ok(threadAnchorSchema.safeParse({ kind: "intent", ref: null }).success);
  assert.ok(threadAnchorSchema.safeParse({ kind: "artifact", ref: "requirements-analysis" }).success);
  assert.equal(threadAnchorSchema.safeParse({ kind: "stage", ref: null }).success, false);
  assert.equal(threadAnchorSchema.safeParse({ kind: "intent", ref: "x" }).success, false);
});

test("a thread without a title takes its first line", () => {
  assert.equal(threadTitle("  ", "Is FR-2 testable?\nMore detail"), "Is FR-2 testable?");
  assert.equal(threadTitle("Given", "body"), "Given");
  assert.equal(threadTitle("", ""), "Discussion");
});
