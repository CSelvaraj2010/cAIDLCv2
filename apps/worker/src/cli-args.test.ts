import assert from "node:assert/strict";
import test from "node:test";
import { startArgs } from "./cli-args.js";

test("start takes text then scope, or --scope anywhere; a flag is never the intent", () => {
  assert.deepEqual(startArgs(["Fix slugify", "bugfix"]), { text: "Fix slugify", scopeId: "bugfix" });
  assert.deepEqual(startArgs(["--scope", "bugfix", "Fix slugify"]), { text: "Fix slugify", scopeId: "bugfix" });
  assert.deepEqual(startArgs(["Fix slugify", "--scope", "poc"]), { text: "Fix slugify", scopeId: "poc" });
  assert.deepEqual(startArgs(["Fix slugify"]), { text: "Fix slugify", scopeId: undefined });
  assert.throws(() => startArgs(["--scoep", "bugfix", "Fix"]), /Unknown option --scoep/);
  assert.throws(() => startArgs(["--scope"]), /needs a scope id/);
  assert.throws(() => startArgs([]), /requires the intent text/);
});
