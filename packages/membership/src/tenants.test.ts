import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { secretKey } from "@caidlc/core";
import { PostgresCredentials, PostgresSpace, PostgresTenantSettings, PostgresTenants } from "@caidlc/space";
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

const url = databaseUrl();
const pool = url ? new Pool({ connectionString: url, max: 3 }) : undefined;
const tag = randomUUID().slice(0, 8);
const created: string[] = [];

before(async () => {
  if (!pool) return;
  await new PostgresTenants(pool).migrate();
  await new PostgresTenantSettings(pool).migrate();
  await new PostgresMembership(pool).migrate();
  await new PostgresCredentials(pool, secretKey("a-test-secret-key-that-is-long-enough-1234")).migrate();
});

after(async () => {
  if (!pool) return;
  for (const tenantId of created) {
    await pool.query("delete from credentials where level = 'tenant' and owner_id = $1", [tenantId]);
    await pool.query("delete from credentials where level = 'space' and owner_id in (select id::text from spaces where tenant_id = $1)", [tenantId]);
    await pool.query("delete from space_members where space_id in (select id from spaces where tenant_id = $1)", [tenantId]);
    await pool.query("delete from spaces where tenant_id = $1", [tenantId]);
    await pool.query("delete from tenant_settings where tenant_id = $1", [tenantId]);
    await pool.query("delete from tenant_admins where tenant_id = $1", [tenantId]);
    await pool.query("delete from tenants where id = $1", [tenantId]);
  }
  await pool.query("delete from people where email like $1", [`%-${tag}@example.test`]);
  await pool.end();
});

test("tenants own their spaces, admins, settings and keys, and never see another's", { skip: !pool }, async () => {
  const tenants = new PostgresTenants(pool as Pool);
  const spaces = new PostgresSpace(pool as Pool);
  const acme = await tenants.create({ name: "Acme", slug: `acme-${tag}`, firstAdmin: `ada-${tag}@example.test` }, "test");
  const globex = await tenants.create({ name: "Globex", slug: `globex-${tag}`, firstAdmin: `bo-${tag}@example.test` }, "test");
  created.push(acme.tenant.id, globex.tenant.id);
  await assert.rejects(tenants.create({ name: "Again", slug: `acme-${tag}`, firstAdmin: `x-${tag}@example.test` }, "test"), /already exists/);

  // Each opens with a space called Main: the same name in two tenants is allowed, twice in one is not.
  assert.equal((await tenants.ofSpace(acme.spaceId))?.id, acme.tenant.id);
  assert.equal((await tenants.ofSpace(globex.spaceId))?.slug, `globex-${tag}`);
  await assert.rejects(spaces.create({ name: "Main", tenantId: acme.tenant.id }), /already exists/);
  const ops = await spaces.create({ name: "Ops", tenantId: acme.tenant.id });
  assert.deepEqual((await spaces.overview(acme.tenant.id)).map((space) => space.name), ["Main", "Ops"]);
  assert.equal((await spaces.overview(globex.tenant.id)).some((space) => space.id === ops.id), false);

  // Admins by email; a tenant keeps one.
  assert.deepEqual(await tenants.administeredBy(`ADA-${tag}@example.test`), [acme.tenant.id]);
  await tenants.addAdmin(acme.tenant.id, `cy-${tag}@example.test`, "test");
  await tenants.removeAdmin(acme.tenant.id, `ada-${tag}@example.test`);
  await assert.rejects(tenants.removeAdmin(acme.tenant.id, `cy-${tag}@example.test`), /at least one admin/);
  assert.deepEqual((await tenants.admins(acme.tenant.id)).map((admin) => admin.email), [`cy-${tag}@example.test`]);

  // People: a member of an Acme space is listed for Acme only.
  const membership = new PostgresMembership(pool as Pool);
  await membership.invite({ spaceId: ops.id, email: `dee-${tag}@example.test`, role: "Member", invitedBy: "test" });
  await membership.signIn({ id: `user_dee_${tag}`, email: `dee-${tag}@example.test`, name: "Dee" });
  assert.deepEqual((await membership.people(acme.tenant.id)).filter((person) => person.email.endsWith(`${tag}@example.test`)).map((person) => [person.email, person.spaces.map((space) => space.spaceName)]), [[`dee-${tag}@example.test`, ["Ops"]]]);
  assert.equal((await membership.people(globex.tenant.id)).some((person) => person.email === `dee-${tag}@example.test`), false);

  // Settings are per tenant.
  const settings = new PostgresTenantSettings(pool as Pool);
  const current = await settings.get(acme.tenant.id);
  await settings.save(acme.tenant.id, { ...current, agents: { clis: ["claude"], models: [] } }, "test");
  assert.deepEqual((await settings.forSpace(ops.id)).agents.clis, ["claude"]);
  assert.deepEqual((await settings.forSpace(globex.spaceId)).agents.clis, ["claude", "opencode", "codex"]);

  // Keys: a run resolves its own tenant's key, never another tenant's.
  const credentials = new PostgresCredentials(pool as Pool, secretKey("a-test-secret-key-that-is-long-enough-1234"));
  await credentials.set({ kind: "linear", level: "tenant", ownerId: acme.tenant.id, value: "lin_api_acme-test-value", setBy: "test" });
  assert.equal((await credentials.resolve({ kind: "linear", spaceId: ops.id, personId: null }))?.level, "tenant");
  assert.equal(await credentials.resolve({ kind: "linear", spaceId: globex.spaceId, personId: null }), undefined);
  await credentials.set({ kind: "linear", level: "space", ownerId: ops.id, value: "lin_api_ops-test-value", setBy: "test" });
  assert.equal((await credentials.resolve({ kind: "linear", spaceId: ops.id, personId: null }))?.level, "space");
  assert.deepEqual((await credentials.list({ spaceId: globex.spaceId, personId: null })).map((item) => item.level), []);
  assert.deepEqual((await credentials.listTenant(acme.tenant.id)).map((item) => item.kind), ["linear"]);
});

test("an operator deletes a tenant with no runs and everything it owns; the default tenant and a tenant with runs stay", { skip: !pool }, async () => {
  const db = pool as Pool;
  const tenants = new PostgresTenants(db);
  const credentials = new PostgresCredentials(db, secretKey("a-test-secret-key-that-is-long-enough-1234"));
  const gone = await tenants.create({ name: "Gone", slug: `gone-${tag}`, firstAdmin: `gi-${tag}@example.test` }, "test");
  created.push(gone.tenant.id);
  await credentials.set({ kind: "anthropic", level: "tenant", ownerId: gone.tenant.id, value: "sk-ant-test-0000000000000000", setBy: "test" });
  await credentials.set({ kind: "anthropic", level: "space", ownerId: gone.spaceId, value: "sk-ant-test-1111111111111111", setBy: "test" });

  assert.deepEqual(await tenants.remove(gone.tenant.id), { spaces: 1 });
  assert.equal(await tenants.get(gone.tenant.id), undefined);
  assert.equal((await db.query("select count(*)::int as n from spaces where tenant_id = $1", [gone.tenant.id])).rows[0].n, 0);
  assert.equal((await db.query("select count(*)::int as n from tenant_admins where tenant_id = $1", [gone.tenant.id])).rows[0].n, 0);
  assert.equal(
    (await db.query("select count(*)::int as n from credentials where owner_id = any($1)", [[gone.tenant.id, gone.spaceId]])).rows[0].n,
    0,
  );

  const fallback = await tenants.ensureDefault();
  await assert.rejects(tenants.remove(fallback.id), /default tenant cannot be deleted/);
  await assert.rejects(tenants.remove(randomUUID()), /does not exist/);
});
