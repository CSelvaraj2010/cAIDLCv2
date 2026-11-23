import assert from "node:assert/strict";
import test from "node:test";
import { auditTarget } from "./server.js";

test("an audited call keeps only an id-like target, never what was written (slice 22)", () => {
  assert.equal(auditTarget({ id: "requirements-analysis" }), "id=requirements-analysis");
  assert.equal(auditTarget({ query: "  slug   whitespace " }), "query=slug whitespace");
  assert.equal(auditTarget({ artifactType: "requirements", content: "# secret body" }), "artifactType=requirements");
  assert.equal(auditTarget({ content: "# a whole document", body: "x" }), null);
  assert.equal(auditTarget({}), null);
  const long = auditTarget({ query: "q".repeat(300) }) ?? "";
  assert.ok(long.length <= "query=".length + 120);
  assert.ok(long.endsWith("..."));
});
