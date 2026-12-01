import assert from "node:assert/strict";
import test from "node:test";
import { businessRoleSchema, businessRoles, canGrant, roleAllows, roleSchema, spaceActions } from "./membership.js";

test("space roles (slice 40, as the sample): Owner does everything, including deleting; Member composes, answers and discusses", () => {
  for (const action of spaceActions) assert.equal(roleAllows("Owner", action), true, action);
  for (const action of ["read", "post", "answer", "start-intent"] as const) assert.equal(roleAllows("Member", action), true, action);
  for (const action of ["invite", "edit-settings", "redact", "delete-intent", "delete-space"] as const) {
    assert.equal(roleAllows("Member", action), false, action);
  }
  assert.equal(canGrant("Owner", "Owner"), true, "an Owner makes other Owners");
  assert.equal(canGrant("Member", "Member"), false);
  assert.equal(roleSchema.safeParse("Admin").success, false, "Admin is no longer a space role");
});

test("business roles are the sample's nine and never a space role", () => {
  assert.equal(businessRoles.length, 9);
  assert.equal(businessRoleSchema.safeParse("Architect").success, true);
  assert.equal(businessRoleSchema.safeParse("Owner").success, false);
  assert.equal(roleSchema.safeParse("Product Owner / Product Manager").success, false);
});
