import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { canGrant, roleAllows } from "@caidlc/core";
import { PostgresSpace, PostgresTenants } from "@caidlc/space";
import { Pool } from "pg";
import { PostgresMembership } from "./postgres-membership.js";

function databaseUrl(): string | undefined {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  try {
    return readFileSync(new URL("../../../.env", import.meta.url), "utf8")
      .split(/\r?\n/)
      .find((line) => line.startsWith("DATABASE_URL="))
      ?.slice("DATABASE_URL=".length);
  } catch {
    return undefined;
  }
}

test("roles: Members read, post, answer, and start; only Owner and Admin invite, edit settings, and redact", () => {
  for (const action of ["read", "post", "answer", "start-intent"] as const) assert.equal(roleAllows("Member", action), true);
  for (const action of ["invite", "edit-settings", "redact"] as const) {
    assert.equal(roleAllows("Member", action), false);
    assert.equal(roleAllows("Admin", action), true);
  }
  assert.equal(canGrant("Admin", "Owner"), false);
  assert.equal(canGrant("Admin", "Member"), true);
  assert.equal(canGrant("Member", "Member"), false);
});

const url = databaseUrl();
const pool = url ? new Pool({ connectionString: url, max: 2 }) : undefined;
const tag = randomUUID().slice(0, 8);
const emails = { owner: `owner-${tag}@example.test`, invitee: `Invitee-${tag}@Example.test`, other: `other-${tag}@example.test` };
let spaceId = "";

before(async () => {
  if (!pool) return;
  const spaces = new PostgresSpace(pool);
  await spaces.migrate();
  await new PostgresTenants(pool).migrate();
  spaceId = (await spaces.create({ name: `membership-test-${tag}` })).id;
  await new PostgresMembership(pool).migrate();
});

after(async () => {
  if (!pool) return;
  await pool.query("delete from space_members where space_id = $1", [spaceId]);
  await pool.query("delete from people where email like $1", [`%-${tag}@example.test`]);
  await pool.query("delete from spaces where id = $1", [spaceId]);
  await pool.end();
});

test("bootstrap, invite before sign-in, claim on sign-in, and the last Owner stays", { skip: !pool }, async () => {
  const store = new PostgresMembership(pool as Pool);
  const owner = await store.signIn(
    { id: `user_owner_${tag}`, email: emails.owner, name: "Owner" },
    { email: emails.owner, spaceId },
  );
  assert.equal(owner.platformAdmin, true, "the bootstrap email becomes platform admin");
  assert.equal(await store.role(spaceId, owner.id), "Owner");

  const invited = await store.invite({ spaceId, email: emails.invitee, role: "Member", invitedBy: owner.id });
  assert.equal(invited.status, "INVITED");
  assert.equal(invited.email, emails.invitee.toLowerCase(), "emails are stored lower-case");
  assert.equal(invited.personId, null);

  const person = await store.signIn({ id: `user_inv_${tag}`, email: emails.invitee.toUpperCase(), name: null });
  assert.equal(person.platformAdmin, false);
  assert.equal(await store.role(spaceId, person.id), "Member", "signing in claims the invite");
  assert.deepEqual(await store.spacesOf(person.id), [{ spaceId, role: "Member" }]);

  await store.invite({ spaceId, email: emails.invitee, role: "Admin", invitedBy: owner.id });
  assert.equal(await store.role(spaceId, person.id), "Admin", "a repeat invite changes the role");

  const stranger = await store.signIn({ id: `user_other_${tag}`, email: emails.other, name: null });
  assert.equal(await store.role(spaceId, stranger.id), undefined, "a non-member has no role");

  const members = await store.members(spaceId);
  assert.deepEqual(
    members.map((member) => [member.role, member.status]),
    [
      ["Owner", "ACTIVE"],
      ["Admin", "ACTIVE"],
    ],
  );
  await assert.rejects(store.remove(spaceId, emails.owner), /at least one Owner/);
  await store.remove(spaceId, emails.invitee);
  assert.equal(await store.role(spaceId, person.id), undefined);
});

test("Platform settings > Users: people with their spaces, and platform admin granted and removed", { skip: !pool }, async () => {
  const store = new PostgresMembership(pool as Pool);
  const person = await store.signIn({ id: `user_other_${tag}`, email: emails.other, name: "Other" });
  await store.invite({ spaceId, email: emails.other, role: "Member", invitedBy: "test" });
  await store.signIn({ id: person.id, email: emails.other, name: "Other" });
  const listed = (await store.people()).find((item) => item.id === person.id);
  assert.equal(listed?.platformAdmin, false);
  assert.deepEqual(listed?.spaces.map((space) => [space.spaceId, space.role]), [[spaceId, "Member"]]);
  assert.equal((await store.setPlatformAdmin(person.id, true)).platformAdmin, true);
  assert.equal((await store.setPlatformAdmin(person.id, false)).platformAdmin, false);
  await assert.rejects(store.setPlatformAdmin(`user_nobody_${tag}`, true), /No person/);
});
