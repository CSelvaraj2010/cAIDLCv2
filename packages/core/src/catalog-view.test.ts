import assert from "node:assert/strict";
import test from "node:test";
import { membershipLabel, openedBody, scopeMembership } from "./catalog.js";

test("EXECUTE and SKIP placements are not labeled Missing", () => {
  assert.equal(scopeMembership({ bugfix: "EXECUTE" }, "bugfix"), "EXECUTE");
  assert.equal(membershipLabel(scopeMembership({ bugfix: "EXECUTE" }, "bugfix")), "EXECUTE");
  assert.equal(scopeMembership({ bugfix: "SKIP", feature: "EXECUTE" }, "bugfix"), "SKIP");
  assert.equal(membershipLabel("SKIP"), "SKIP");
  assert.equal(scopeMembership({ bugfix: "EXECUTE" }, "feature"), "missing");
  assert.equal(membershipLabel("missing"), "Missing");
});

test("a stored template body opens and an empty body does not", () => {
  const body = "## What AI-DLC does for you\n\n## Where things live\n";
  assert.equal(openedBody(body), body);
  assert.equal(openedBody(undefined), undefined);
  assert.equal(openedBody(""), undefined);
});
