import type { Pool } from "pg";
import {
  emailSchema,
  memberSchema,
  personSchema,
  businessRoleSchema,
  roleSchema,
  type BusinessRole,
  type Member,
  type MembershipStore,
  type Person,
  type PersonOverview,
  type Role,
} from "@caidlc/core";
import { membershipSchemaSql } from "./schema.js";

type PersonRow = { id: string; email: string; name: string | null; platform_admin: boolean };
type MemberRow = {
  space_id: string;
  email: string;
  person_id: string | null;
  role: string;
  status: string;
  invited_by: string | null;
  business_roles: unknown;
};

const toPerson = (row: PersonRow): Person =>
  personSchema.parse({ id: row.id, email: row.email, name: row.name, platformAdmin: row.platform_admin });

const toMember = (row: MemberRow): Member =>
  memberSchema.parse({
    spaceId: row.space_id,
    email: row.email,
    personId: row.person_id,
    role: row.role,
    status: row.status,
    invitedBy: row.invited_by,
    businessRoles: Array.isArray(row.business_roles) ? row.business_roles.filter((role) => businessRoleSchema.safeParse(role).success) : [],
  });

/** Members and people on Postgres. The member row is ours; the identity provider only proves who signed in. */
export class PostgresMembership implements MembershipStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(membershipSchemaSql);
    // Slice 40, as the sample: Owner and Member only. Admins become Owners, and a space may have several.
    await this.pool.query("alter table space_members add column if not exists business_roles jsonb not null default '[]'::jsonb");
    await this.pool.query("update space_members set role = 'Owner', updated_at = now() where role = 'Admin'");
    await this.pool.query("alter table space_members drop constraint if exists space_members_role_check");
    await this.pool.query("alter table space_members add constraint space_members_role_check check (role in ('Owner', 'Member'))");
  }

  async signIn(
    input: { id: string; email: string; name: string | null },
    bootstrap?: { email: string; spaceId: string },
  ): Promise<Person> {
    const email = emailSchema.parse(input.email);
    const isBootstrap = bootstrap !== undefined && emailSchema.parse(bootstrap.email) === email;
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const person = await client.query<PersonRow>(
        `insert into people (id, email, name, platform_admin)
         values ($1, $2, $3, $4)
         on conflict (id) do update
           set email = excluded.email,
               name = excluded.name,
               platform_admin = people.platform_admin or excluded.platform_admin,
               last_seen_at = now()
         returning id, email, name, platform_admin`,
        [input.id, email, input.name, isBootstrap],
      );
      // An invite is for an email; signing in with that email claims it.
      await client.query(
        `update space_members set person_id = $1, status = 'ACTIVE', updated_at = now()
         where email = $2 and status = 'INVITED'`,
        [input.id, email],
      );
      if (isBootstrap && bootstrap) {
        await client.query(
          `insert into space_members (space_id, email, person_id, role, status, invited_by)
           values ($1, $2, $3, 'Owner', 'ACTIVE', null)
           on conflict (space_id, email) do update
             set person_id = excluded.person_id, role = 'Owner', status = 'ACTIVE', updated_at = now()`,
          [bootstrap.spaceId, email, input.id],
        );
        // The bootstrap operator also administers that space's tenant (ADR 0010).
        const admins = await client.query<{ present: string | null }>("select to_regclass('tenant_admins')::text as present");
        if (admins.rows[0]?.present) {
          await client.query(
            `insert into tenant_admins (tenant_id, email, added_by)
             select tenant_id, $2, 'bootstrap' from spaces where id = $1
             on conflict do nothing`,
            [bootstrap.spaceId, email],
          );
        }
      }
      await client.query("commit");
      return toPerson(person.rows[0] as PersonRow);
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async person(id: string): Promise<Person | undefined> {
    const result = await this.pool.query<PersonRow>(
      "select id, email, name, platform_admin from people where id = $1",
      [id],
    );
    return result.rows[0] ? toPerson(result.rows[0]) : undefined;
  }

  async invite(input: { spaceId: string; email: string; role: Role; invitedBy: string }): Promise<Member> {
    const email = emailSchema.parse(input.email);
    const role = roleSchema.parse(input.role);
    // A repeat invite that would demote the space's last active Owner goes through setRole's check.
    const existing = await this.pool.query<{ role: string }>("select role from space_members where space_id = $1 and email = $2", [input.spaceId, email]);
    if (existing.rows[0]?.role === "Owner" && role !== "Owner") return this.setRole(input.spaceId, email, role);
    const known = await this.pool.query<{ id: string }>("select id from people where email = $1", [email]);
    const personId = known.rows[0]?.id ?? null;
    const result = await this.pool.query<MemberRow>(
      `insert into space_members (space_id, email, person_id, role, status, invited_by)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (space_id, email) do update set role = excluded.role, updated_at = now()
       returning space_id, email, person_id, role, status, invited_by, business_roles`,
      [input.spaceId, email, personId, role, personId ? "ACTIVE" : "INVITED", input.invitedBy],
    );
    return toMember(result.rows[0] as MemberRow);
  }

  async role(spaceId: string, personId: string): Promise<Role | undefined> {
    const result = await this.pool.query<{ role: string }>(
      "select role from space_members where space_id = $1 and person_id = $2 and status = 'ACTIVE'",
      [spaceId, personId],
    );
    const role = result.rows[0]?.role;
    return role ? roleSchema.parse(role) : undefined;
  }

  async members(spaceId: string): Promise<Member[]> {
    const result = await this.pool.query<MemberRow>(
      `select space_id, email, person_id, role, status, invited_by, business_roles from space_members
       where space_id = $1
       order by case role when 'Owner' then 0 else 1 end, email`,
      [spaceId],
    );
    return result.rows.map(toMember);
  }

  async setRole(spaceId: string, email: string, role: Role): Promise<Member> {
    const target = emailSchema.parse(email);
    const next = roleSchema.parse(role);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      // One change at a time per space, so two Owners cannot demote each other at once.
      await client.query("select pg_advisory_xact_lock(81421040, hashtext($1))", [spaceId]);
      const current = await client.query<{ role: string; status: string }>("select role, status from space_members where space_id = $1 and email = $2", [
        spaceId,
        target,
      ]);
      const row = current.rows[0];
      if (!row) throw new Error(`${target} is not a member of this space`);
      if (row.role === "Owner" && next !== "Owner" && row.status === "ACTIVE") {
        const owners = await client.query<{ n: number }>(
          "select count(*)::int as n from space_members where space_id = $1 and role = 'Owner' and status = 'ACTIVE'",
          [spaceId],
        );
        if ((owners.rows[0]?.n ?? 0) <= 1) throw new Error("A space keeps at least one Owner");
      }
      const updated = await client.query<MemberRow>(
        `update space_members set role = $3, updated_at = now() where space_id = $1 and email = $2
         returning space_id, email, person_id, role, status, invited_by, business_roles`,
        [spaceId, target, next],
      );
      await client.query("commit");
      return toMember(updated.rows[0] as MemberRow);
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async setBusinessRoles(spaceId: string, email: string, roles: readonly BusinessRole[]): Promise<Member> {
    const target = emailSchema.parse(email);
    const parsed = [...new Set(roles.map((role) => businessRoleSchema.parse(role)))];
    const updated = await this.pool.query<MemberRow>(
      `update space_members set business_roles = $3::jsonb, updated_at = now() where space_id = $1 and email = $2
       returning space_id, email, person_id, role, status, invited_by, business_roles`,
      [spaceId, target, JSON.stringify(parsed)],
    );
    const row = updated.rows[0];
    if (!row) throw new Error(`${target} is not a member of this space`);
    return toMember(row);
  }

  async spacesOf(personId: string): Promise<{ spaceId: string; role: Role }[]> {
    const result = await this.pool.query<{ space_id: string; role: string }>(
      "select space_id, role from space_members where person_id = $1 and status = 'ACTIVE'",
      [personId],
    );
    return result.rows.map((row) => ({ spaceId: row.space_id, role: roleSchema.parse(row.role) }));
  }

  async remove(spaceId: string, email: string): Promise<void> {
    const target = emailSchema.parse(email);
    const owners = await this.pool.query<{ email: string }>(
      "select email from space_members where space_id = $1 and role = 'Owner' and status = 'ACTIVE'",
      [spaceId],
    );
    if (owners.rows.length === 1 && owners.rows[0]?.email === target) {
      throw new Error("A space keeps at least one Owner");
    }
    await this.pool.query("delete from space_members where space_id = $1 and email = $2", [spaceId, target]);
  }

  async people(tenantId?: string): Promise<PersonOverview[]> {
    // With a tenant (ADR 0010): only people in its spaces or among its admins, and only its spaces.
    const result = await this.pool.query<PersonRow & { last_seen_at: Date; spaces: { spaceId: string; spaceName: string; role: string }[] | null }>(
      `select p.id, p.email, p.name, p.platform_admin, p.last_seen_at,
         coalesce(json_agg(json_build_object('spaceId', m.space_id, 'spaceName', s.name, 'role', m.role)
           order by s.name) filter (where s.id is not null), '[]') as spaces
       from people p
       left join space_members m on m.person_id = p.id and m.status = 'ACTIVE'
       left join spaces s on s.id = m.space_id and ($1::uuid is null or s.tenant_id = $1::uuid)
       where $1::uuid is null
          or exists (select 1 from space_members m2 join spaces s2 on s2.id = m2.space_id
                     where m2.person_id = p.id and m2.status = 'ACTIVE' and s2.tenant_id = $1::uuid)
          or exists (select 1 from tenant_admins a where a.tenant_id = $1::uuid and a.email = lower(p.email))
       group by p.id
       order by p.platform_admin desc, lower(p.email)`,
      [tenantId ?? null],
    );
    return result.rows.map((row) => ({
      ...toPerson(row),
      lastSeenAt: row.last_seen_at.toISOString(),
      spaces: (row.spaces ?? []).map((space) => ({ spaceId: space.spaceId, spaceName: space.spaceName, role: roleSchema.parse(space.role) })),
    }));
  }

  async setPlatformAdmin(personId: string, on: boolean): Promise<Person> {
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      // Serialized so two admins removing each other cannot leave the platform with none.
      await client.query("select pg_advisory_xact_lock(81421003)");
      if (!on) {
        const admins = await client.query<{ id: string }>("select id from people where platform_admin");
        if (admins.rows.length === 1 && admins.rows[0]?.id === personId) {
          throw new Error("The platform keeps at least one platform admin");
        }
      }
      const result = await client.query<PersonRow>(
        "update people set platform_admin = $2 where id = $1 returning id, email, name, platform_admin",
        [personId, on],
      );
      const row = result.rows[0];
      if (!row) throw new Error(`No person ${personId}`);
      await client.query("commit");
      return toPerson(row);
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
}
