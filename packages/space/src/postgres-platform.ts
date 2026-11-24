import type { Pool } from "pg";
import { parsePlatformSettings, platformSettingsSchema, type PlatformSettings, type PlatformStore } from "@caidlc/core";

/** Platform settings (slice 31): one row a platform admin edits. Absent, the defaults apply. */
export class PostgresPlatform implements PlatformStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(`
      create table if not exists platform_settings (
        key text primary key,
        value jsonb not null,
        updated_by text,
        updated_at timestamptz not null default now()
      )`);
  }

  async get(): Promise<PlatformSettings> {
    const result = await this.pool.query<{ value: unknown }>("select value from platform_settings where key = 'settings'");
    return parsePlatformSettings(result.rows[0]?.value);
  }

  async save(settings: PlatformSettings, by: string): Promise<PlatformSettings> {
    const parsed = platformSettingsSchema.parse(settings);
    await this.pool.query(
      `insert into platform_settings (key, value, updated_by) values ('settings', $1::jsonb, $2)
       on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = now()`,
      [JSON.stringify(parsed), by],
    );
    return parsed;
  }
}
