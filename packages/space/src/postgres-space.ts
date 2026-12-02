import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import {
  defaultRuntimeSettings,
  repositoryBindingSchema,
  type RepositoryBinding,
  runtimeSettingsSchema,
  trackerBindingSchema,
  type TrackerBinding,
  parseBoardAutomation,
  spaceCreateSchema,
  spaceSchema,
  type RuntimeSettings,
  type Space,
  type SpaceCreate,
  type SpaceStore,
} from "@caidlc/core";
import { spaceSchemaSql } from "./schema.js";
import { PostgresAttachments } from "./attachments.js";
import { deploymentEnvironmentsSchema, type DeploymentEnvironment } from "@caidlc/core";
import { DEFAULT_TENANT_SLUG, parseSpaceWorkflow, spaceWorkflowSchema, type CliId, type SpaceWorkflow } from "@caidlc/core";

const DEFAULT_SPACE_NAME = "default";

type SpaceRow = {
  id: string;
  name: string;
  cli: string;
  model: string;
  park_release_seconds: number | string;
  parallelism: number | string;
  pr_strategy: string;
  automation: unknown;
  models: unknown;
};

const SPACE_COLUMNS = `id, name, cli, model, park_release_seconds, parallelism, pr_strategy, automation, models`;

export class PostgresSpace implements SpaceStore {
  constructor(private readonly pool: Pool) {}

  async attachmentBody(spaceId: string, digest: string): Promise<string | undefined> {
    return new PostgresAttachments(this.pool).body(spaceId, digest);
  }

  async migrate(): Promise<void> {
    await this.pool.query(spaceSchemaSql);
    // Slice 45: attachment text, stored once per space.
    await new PostgresAttachments(this.pool).migrate();
    // Slice 19: a description and the space's deployment environments.
    await this.pool.query(`
      alter table spaces add column if not exists description text not null default '';
      alter table spaces add column if not exists environments jsonb not null default '[]'::jsonb;
    `);
    // Slice 20b: the Work board toggles and the default scope (ADR 0007).
    await this.pool.query(`alter table spaces add column if not exists automation jsonb`);
    // Slice 39: model override per CLI.
    await this.pool.query(`alter table spaces add column if not exists models jsonb`);
    // A space from before slice 39 chose one model, for its CLI: that becomes its override for that CLI.
    await this.pool.query(`update spaces set models = jsonb_build_object(cli, model) where models is null`);
    // Slice 24: the host a repository lives on (ADR 0003). Bindings made before it are local.
    await this.pool.query(`alter table space_repositories add column if not exists host text not null default 'local'`);
    // ADR 0010: every space belongs to a tenant; names are unique within one. The default tenant takes the rest.
    await this.pool.query(
      `create table if not exists tenants (
         id uuid primary key,
         slug text not null unique,
         name text not null,
         workos_org_id text unique,
         created_at timestamptz not null default now()
       )`,
    );
    await this.pool.query(`insert into tenants (id, slug, name) values ($1, $2, 'Default') on conflict (slug) do nothing`, [
      randomUUID(),
      DEFAULT_TENANT_SLUG,
    ]);
    await this.pool.query(`
      alter table spaces add column if not exists tenant_id uuid references tenants (id);
      update spaces set tenant_id = (select id from tenants where slug = '${DEFAULT_TENANT_SLUG}') where tenant_id is null;
      alter table spaces alter column tenant_id set not null;
      alter table spaces drop constraint if exists spaces_name_key;
      create unique index if not exists spaces_tenant_name on spaces (tenant_id, name);
    `);
    // Slice 30: the workflow version the space's new intents walk (ADR 0004). Null is the baseline.
    await this.pool.query(`alter table spaces add column if not exists workflow jsonb`);
    // Slice 35: when the binding was last verified (bound, or checked with Verify).
    await this.pool.query(`alter table space_repositories add column if not exists verified_at timestamptz`);
    // Slice 42, as the sample: several repositories per space, keyed by name, in the order they were added.
    await this.pool.query(`alter table space_repositories add column if not exists position integer not null default 0`);
    const key = await this.pool.query<{ n: number }>(
      `select count(*)::int as n from information_schema.key_column_usage
        where table_name = 'space_repositories' and constraint_name = 'space_repositories_pkey'`,
    );
    if ((key.rows[0]?.n ?? 0) < 2) {
      await this.pool.query(`alter table space_repositories drop constraint if exists space_repositories_pkey`);
      await this.pool.query(`alter table space_repositories add constraint space_repositories_pkey primary key (space_id, name)`);
    }
    // Slice 31: the published toolchain image the space's stages run in. Null is the platform's default.
    await this.pool.query(`alter table spaces add column if not exists toolchain text`);
    // Slice 27: the issue tracker a space's Intake lists (ADR 0006).
    await this.pool.query(`
      create table if not exists space_trackers (
        space_id uuid primary key references spaces (id),
        kind text not null check (kind in ('linear', 'jira')),
        teams jsonb not null,
        updated_at timestamptz not null default now()
      )`);
    // Slice 43, as the sample: several trackers per space, one binding of each kind.
    const trackerKey = await this.pool.query<{ n: number }>(
      `select count(*)::int as n from information_schema.key_column_usage
        where table_name = 'space_trackers' and constraint_name = 'space_trackers_pkey'`,
    );
    if ((trackerKey.rows[0]?.n ?? 0) < 2) {
      await this.pool.query(`alter table space_trackers drop constraint if exists space_trackers_pkey`);
      await this.pool.query(`alter table space_trackers add constraint space_trackers_pkey primary key (space_id, kind)`);
    }
  }

  /** Name and description, for Space settings > General. */
  async profile(id: string): Promise<{ name: string; description: string } | undefined> {
    const result = await this.pool.query<{ name: string; description: string }>("select name, description from spaces where id = $1", [
      spaceSchema.shape.id.parse(id),
    ]);
    return result.rows[0];
  }

  async saveProfile(id: string, profile: { name: string; description: string }): Promise<void> {
    const name = profile.name.trim();
    if (name.length === 0 || name.length > 80) throw new Error("A space name is 1 to 80 characters");
    try {
      await this.pool.query("update spaces set name = $2, description = $3, updated_at = now() where id = $1", [
        spaceSchema.shape.id.parse(id),
        name,
        profile.description.trim().slice(0, 1000),
      ]);
    } catch (error) {
      if (error instanceof Error && /unique/i.test(error.message)) throw new Error(`A space named ${name} already exists`);
      throw error;
    }
  }

  /** The deployment environments the space's Operation stages may target. */
  async environments(id: string): Promise<DeploymentEnvironment[]> {
    const result = await this.pool.query<{ environments: unknown }>("select environments from spaces where id = $1", [spaceSchema.shape.id.parse(id)]);
    return deploymentEnvironmentsSchema.parse(result.rows[0]?.environments ?? []);
  }

  async saveEnvironments(id: string, environments: readonly DeploymentEnvironment[]): Promise<void> {
    const parsed = deploymentEnvironmentsSchema.parse(environments);
    await this.pool.query("update spaces set environments = $2::jsonb, updated_at = now() where id = $1", [
      spaceSchema.shape.id.parse(id),
      JSON.stringify(parsed),
    ]);
  }

  async create(input: SpaceCreate): Promise<Space> {
    const parsed = spaceCreateSchema.parse(input);
    const settings = runtimeSettingsSchema.parse(parsed.settings ?? defaultRuntimeSettings);
    const id = randomUUID();
    try {
      await this.pool.query(
        `insert into spaces (id, name, cli, model, park_release_seconds, parallelism, pr_strategy, tenant_id)
         values ($1, $2, $3, $4, $5, $6, $7, coalesce($8::uuid, (select id from tenants where slug = '${DEFAULT_TENANT_SLUG}')))`,
        [id, parsed.name, settings.cli, settings.model, settings.parkReleaseSeconds, settings.parallelism, settings.prStrategy, parsed.tenantId ?? null],
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new Error(`Space ${parsed.name} already exists`);
      }
      throw error;
    }
    return spaceSchema.parse({ id, name: parsed.name, settings });
  }

  async get(id: string): Promise<Space | undefined> {
    const parsedId = spaceSchema.shape.id.parse(id);
    const result = await this.pool.query<SpaceRow>(
      `select ${SPACE_COLUMNS} from spaces where id = $1`,
      [parsedId],
    );
    const row = result.rows[0];
    return row ? toSpace(row) : undefined;
  }

  async saveSettings(id: string, settings: RuntimeSettings): Promise<Space> {
    const parsedId = spaceSchema.shape.id.parse(id);
    const parsed = runtimeSettingsSchema.parse(settings);
    const updated = await this.pool.query<SpaceRow>(
      `update spaces
       set cli = $2,
           model = $3,
           park_release_seconds = $4,
           parallelism = $5,
           pr_strategy = $6,
           automation = $7::jsonb,
           models = coalesce($8::jsonb, models),
           updated_at = now()
       where id = $1
       returning ${SPACE_COLUMNS}`,
      [parsedId, parsed.cli, parsed.model, parsed.parkReleaseSeconds, parsed.parallelism, parsed.prStrategy, JSON.stringify(parsed.automation), parsed.models ? JSON.stringify(parsed.models) : null],
    );
    const row = updated.rows[0];
    if (!row) {
      throw new Error(`Unknown space ${parsedId}`);
    }
    return toSpace(row);
  }

  async bindRepository(spaceId: string, binding: RepositoryBinding): Promise<RepositoryBinding> {
    const parsed = repositoryBindingSchema.parse(binding);
    const space = await this.get(spaceId);
    if (!space) {
      throw new Error(`Space ${spaceId} was not found`);
    }
    // A binding with a name the space already has replaces it (Rebind); a new name adds a repository (slice 42).
    await this.pool.query(
      `insert into space_repositories (space_id, name, url, base_branch, host, verified_at, position)
       values ($1, $2, $3, $4, $5, now(), (select coalesce(max(position) + 1, 0) from space_repositories where space_id = $1))
       on conflict (space_id, name) do update
         set url = excluded.url, base_branch = excluded.base_branch, host = excluded.host,
             updated_at = now(), verified_at = now()`,
      [spaceId, parsed.name, parsed.url, parsed.baseBranch, parsed.host],
    );
    return parsed;
  }

  /** Every repository the space binds, the first one added first (slice 42). */
  async repositories(spaceId: string): Promise<RepositoryBinding[]> {
    const result = await this.pool.query<{ name: string; url: string; base_branch: string; host: string }>(
      `select name, url, base_branch, host from space_repositories where space_id = $1 order by position, name`,
      [spaceId],
    );
    return result.rows.map((row) => repositoryBindingSchema.parse({ name: row.name, url: row.url, baseBranch: row.base_branch, host: row.host }));
  }

  /** Removes one repository from the space (slice 42). Runs already started keep their branches. */
  async removeRepository(spaceId: string, name: string): Promise<boolean> {
    const result = await this.pool.query("delete from space_repositories where space_id = $1 and name = $2", [spaceId, name]);
    return (result.rowCount ?? 0) > 0;
  }

  /** Records a successful Verify (slice 35) of one repository, or of the first; returns when, or null with none. */
  async markRepositoryVerified(spaceId: string, name?: string): Promise<string | null> {
    const result = await this.pool.query<{ verified_at: Date }>(
      `update space_repositories set verified_at = now()
        where space_id = $1 and name = coalesce($2, (select name from space_repositories where space_id = $1 order by position, name limit 1))
        returning verified_at`,
      [spaceId, name ?? null],
    );
    return result.rows[0]?.verified_at.toISOString() ?? null;
  }

  /** When a repository (the first, with no name) was last verified, or null. */
  async repositoryVerifiedAt(spaceId: string, name?: string): Promise<string | null> {
    const result = await this.pool.query<{ verified_at: Date | null }>(
      `select verified_at from space_repositories where space_id = $1 and ($2::text is null or name = $2) order by position, name limit 1`,
      [spaceId, name ?? null],
    );
    return result.rows[0]?.verified_at?.toISOString() ?? null;
  }

  /** The space's tracker of one kind, or its first (Linear, then Jira). */
  async tracker(spaceId: string, kind?: TrackerBinding["kind"]): Promise<TrackerBinding | undefined> {
    return (await this.trackers(spaceId)).find((binding) => !kind || binding.kind === kind);
  }

  /** Every tracker the space binds (slice 43): Linear teams, and Jira projects, each kind at most once. */
  async trackers(spaceId: string): Promise<TrackerBinding[]> {
    const result = await this.pool.query<{ kind: string; teams: unknown }>(
      "select kind, teams from space_trackers where space_id = $1 order by case kind when 'linear' then 0 else 1 end",
      [spaceId],
    );
    return result.rows.map((row) => trackerBindingSchema.parse({ kind: row.kind, teams: row.teams }));
  }

  /** The workflow version the space's new intents walk (slice 30). Unset is the baseline. */
  async workflow(spaceId: string): Promise<SpaceWorkflow> {
    const result = await this.pool.query<{ workflow: unknown }>("select workflow from spaces where id = $1", [spaceId]);
    return parseSpaceWorkflow(result.rows[0]?.workflow ?? null);
  }

  /** Chooses the space's workflow version. Runs already open keep the version they pinned. */
  async setWorkflow(spaceId: string, choice: SpaceWorkflow): Promise<SpaceWorkflow> {
    const parsed = spaceWorkflowSchema.parse(choice);
    const result = await this.pool.query("update spaces set workflow = $2::jsonb where id = $1", [
      spaceId,
      parsed.mode === "baseline" ? null : JSON.stringify(parsed),
    ]);
    if (result.rowCount === 0) throw new Error(`Unknown space ${spaceId}`);
    return parsed;
  }

  /** The tenant that owns the space (ADR 0010). */
  async tenantOf(spaceId: string): Promise<string | undefined> {
    const result = await this.pool.query<{ tenant_id: string }>("select tenant_id from spaces where id = $1", [spaceId]);
    return result.rows[0]?.tenant_id;
  }

  /** The toolchain id the space picked (slice 31), or null for its tenant's default. */
  async toolchain(spaceId: string): Promise<string | null> {
    const result = await this.pool.query<{ toolchain: string | null }>("select toolchain from spaces where id = $1", [spaceId]);
    return result.rows[0]?.toolchain ?? null;
  }

  async setToolchain(spaceId: string, toolchainId: string | null): Promise<void> {
    const result = await this.pool.query("update spaces set toolchain = $2 where id = $1", [spaceId, toolchainId]);
    if (result.rowCount === 0) throw new Error(`Unknown space ${spaceId}`);
  }

  /**
   * Every space with what it binds and runs, for Platform settings (slice 31): never a credential.
   */
  async overview(tenantId?: string): Promise<
    {
      id: string
      name: string
      cli: string
      model: string
      toolchain: string | null
      repository: { host: string; url: string; baseBranch: string } | null
      tracker: { kind: string; teams: string[] } | null
    }[]
  > {
    const result = await this.pool.query<{
      id: string
      name: string
      cli: string
      model: string
      toolchain: string | null
      host: string | null
      url: string | null
      base_branch: string | null
      kind: string | null
      teams: { key: string }[] | null
    }>(
      `select s.id, s.name, s.cli, s.model, s.toolchain, r.host, r.url, r.base_branch, t.kind, t.teams
       from spaces s
       left join lateral (
         select host, url, base_branch from space_repositories where space_id = s.id order by position, name limit 1
       ) r on true
       left join lateral (
         select kind, teams from space_trackers where space_id = s.id order by case kind when 'linear' then 0 else 1 end limit 1
       ) t on true
       where $1::uuid is null or s.tenant_id = $1::uuid
       order by s.name`,
      [tenantId ?? null],
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      cli: row.cli,
      model: row.model,
      toolchain: row.toolchain,
      repository: row.url ? { host: row.host ?? "local", url: row.url, baseBranch: row.base_branch ?? "main" } : null,
      tracker: row.kind ? { kind: row.kind, teams: (row.teams ?? []).map((team) => team.key) } : null,
    }));
  }

  /**
   * Binds one kind of tracker (slice 43: a space may bind Linear and Jira at once), replacing that kind's binding.
   * Null removes the binding of the kind named, or every binding with no kind.
   */
  async bindTracker(spaceId: string, binding: TrackerBinding | null, kind?: TrackerBinding["kind"]): Promise<void> {
    if (!binding) {
      await this.pool.query("delete from space_trackers where space_id = $1 and ($2::text is null or kind = $2)", [spaceId, kind ?? null]);
      return;
    }
    const parsed = trackerBindingSchema.parse(binding);
    await this.pool.query(
      `insert into space_trackers (space_id, kind, teams) values ($1, $2, $3::jsonb)
       on conflict (space_id, kind) do update set teams = excluded.teams, updated_at = now()`,
      [spaceId, parsed.kind, JSON.stringify(parsed.teams)],
    );
  }

  async repository(spaceId: string): Promise<RepositoryBinding | undefined> {
    const result = await this.pool.query<{ name: string; url: string; base_branch: string; host: string }>(
      `select name, url, base_branch, host from space_repositories where space_id = $1 order by position, name limit 1`,
      [spaceId],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return repositoryBindingSchema.parse({ name: row.name, url: row.url, baseBranch: row.base_branch, host: row.host });
  }

  async ensureDefault(): Promise<Space> {
    const settings = runtimeSettingsSchema.parse(defaultRuntimeSettings);
    await this.pool.query(
      `insert into spaces (id, name, cli, model, park_release_seconds, parallelism, pr_strategy, tenant_id)
       values ($1, $2, $3, $4, $5, $6, $7, (select id from tenants where slug = '${DEFAULT_TENANT_SLUG}'))
       on conflict (tenant_id, name) do nothing`,
      [
        randomUUID(),
        DEFAULT_SPACE_NAME,
        settings.cli,
        settings.model,
        settings.parkReleaseSeconds,
        settings.parallelism,
        settings.prStrategy,
      ],
    );
    const result = await this.pool.query<SpaceRow>(
      `select ${SPACE_COLUMNS} from spaces where name = $1 and tenant_id = (select id from tenants where slug = '${DEFAULT_TENANT_SLUG}')`,
      [DEFAULT_SPACE_NAME],
    );
    const row = result.rows[0];
    if (!row) {
      throw new Error(`Space ${DEFAULT_SPACE_NAME} was not stored`);
    }
    return toSpace(row);
  }
}

function toSpace(row: SpaceRow): Space {
  return spaceSchema.parse({
    id: row.id,
    name: row.name,
    settings: {
      cli: row.cli,
      model: row.model,
      parkReleaseSeconds: Number(row.park_release_seconds),
      parallelism: Number(row.parallelism),
      prStrategy: row.pr_strategy,
      automation: parseBoardAutomation(row.automation),
      ...(modelsOf(row.models) ? { models: modelsOf(row.models) } : {}),
    },
  });
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

/** A stored per-CLI model map (slice 39); none for a space not migrated yet, and anything unreadable is no override. */
function modelsOf(value: unknown): Partial<Record<CliId, string>> | undefined {
  if (value === null || value === undefined) return undefined;
  const parsed = runtimeSettingsSchema.shape.models.safeParse(value);
  return parsed.success ? (parsed.data ?? {}) : {};
}
