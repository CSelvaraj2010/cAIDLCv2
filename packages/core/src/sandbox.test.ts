import assert from "node:assert/strict";
import test from "node:test";
import { sandboxRelativePath } from "./sandbox.js";

test("sandbox paths stay inside the workspace", () => {
  assert.equal(sandboxRelativePath("stage.md"), "stage.md");
  assert.equal(sandboxRelativePath("notes/stage.md"), "notes/stage.md");
  assert.throws(() => sandboxRelativePath("../stage.md"), /workspace/);
  assert.throws(() => sandboxRelativePath("/workspace/stage.md"), /workspace/);
  assert.throws(() => sandboxRelativePath("notes/../../stage.md"), /workspace/);
});
