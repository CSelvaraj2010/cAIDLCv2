import assert from "node:assert/strict";
import test from "node:test";
import { diaryHeadings } from "./memory.js";
import {
  appendPracticeLine,
  candidateIdFor,
  diaryEntryHeadings,
  diaryHasEntry,
  keepLearnings,
  orgBullet,
  practiceLine,
  practiceMarker,
  scopeRunsLearnings,
} from "./learning.js";

const intentId = "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c";
const stageId = "requirements-analysis";
const text = "name test files after the module they test";

test("scope learnings is on or off", () => {
  assert.equal(scopeRunsLearnings("---\nlearnings: off\n---\n"), false);
  assert.equal(scopeRunsLearnings("---\nlearnings: on\n---\n"), true);
  assert.throws(() => scopeRunsLearnings("---\nname: bugfix\n---\n"), /learnings/);
});

test("a diary template comment is not an entry", () => {
  assert.deepEqual(diaryEntryHeadings, diaryHeadings);
  const template = [
    "## Interpretations",
    "<!-- example: 2026-05-29T10:14:32Z — chose REST -->",
    "## Deviations",
    "## Tradeoffs",
    "## Open questions",
    "",
  ].join("\n");
  assert.equal(diaryHasEntry(template), false);
  assert.equal(diaryHasEntry(`${template}- 2026-05-29T10:14:32Z — kept the adapter`), true);
  assert.equal(diaryHasEntry("## Other\n- not a diary heading"), false);
});

test("a practice line is appended once under its heading", () => {
  const marker = practiceMarker(intentId, stageId, text);
  const line = practiceLine(text, "2026-11-12", marker);
  const body = "## Corrections\n\n<!-- note -->\n\n## Mandated\n";
  const once = appendPracticeLine(body, "Corrections", line, marker);
  assert.match(once, /<!-- note -->\n\n- name test files/);
  assert.match(once, /\(learned 2026-11-12\) <!-- cid:/);
  assert.equal(once.includes("## Mandated"), true);
  assert.equal(once.indexOf(line) < once.indexOf("## Mandated"), true);
  assert.equal(appendPracticeLine(once, "Corrections", line, marker), once);
});

test("a missing heading is added at the end", () => {
  const marker = practiceMarker(intentId, stageId, text);
  const line = practiceLine(text, "2026-11-12", marker);
  const next = appendPracticeLine("# Project\n", "Forbidden", line, marker);
  assert.match(next, /\n## Forbidden\n\n- name test files/);
});

test("an org bullet with a date is the same rule", () => {
  const org = "## Forbidden\n\n- NEVER throw across the service boundary (affirmed 2026-05-17)\n";
  assert.equal(
    orgBullet(org, "Forbidden", "NEVER throw across the service boundary"),
    "NEVER throw across the service boundary (affirmed 2026-05-17)",
  );
  assert.equal(orgBullet(org, "Corrections", "NEVER throw across the service boundary"), undefined);
});

test("a kept learning skips org and a no keeps nothing", () => {
  const candidate = {
    candidateId: candidateIdFor(text),
    heading: "Testing Posture" as const,
    text,
  };
  const org = `## Testing Posture\n\n- ${text} (learned 2026-05-01)\n`;
  const skipped = keepLearnings([candidate], [{ candidateId: candidate.candidateId, choice: "project" }], org);
  assert.equal(skipped[0]?.choice, "project");
  assert.equal("skipped" in skipped[0]! && skipped[0].skipped, "org");
  const kept = keepLearnings(
    [candidate],
    [{ candidateId: candidate.candidateId, choice: "team" }],
    "## Testing Posture\n",
  );
  assert.equal(kept[0]?.choice, "team");
  assert.equal("file" in kept[0]! && kept[0].file, "team.md");
  assert.equal("text" in kept[0]! && kept[0].text, text);
  const declined = keepLearnings(
    [candidate],
    [{ candidateId: candidate.candidateId, choice: "no" }],
    "## Testing Posture\n",
  );
  assert.deepEqual(declined, [{ candidateId: candidate.candidateId, choice: "no" }]);
  assert.throws(
    () => keepLearnings([candidate], [{ candidateId: candidate.candidateId, choice: "team" }, { candidateId: candidate.candidateId, choice: "no" }], ""),
    /repeats/,
  );
});
