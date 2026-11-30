import assert from "node:assert/strict";
import test from "node:test";
import { roleAllows } from "./membership.js";

test("deleting (slice 38): Owners and Admins delete intents; only an Owner deletes the space; Members neither", () => {
  assert.equal(roleAllows("Owner", "delete-intent"), true);
  assert.equal(roleAllows("Admin", "delete-intent"), true);
  assert.equal(roleAllows("Member", "delete-intent"), false);
  assert.equal(roleAllows("Owner", "delete-space"), true);
  assert.equal(roleAllows("Admin", "delete-space"), false);
  assert.equal(roleAllows("Member", "delete-space"), false);
  // Admins keep everything else they had.
  assert.equal(roleAllows("Admin", "edit-settings"), true);
  assert.equal(roleAllows("Admin", "redact"), true);
});
