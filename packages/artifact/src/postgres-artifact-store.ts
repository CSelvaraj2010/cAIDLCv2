import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { artifactSchema, artifactWriteSchema, type Artifact, type ArtifactStore, type ArtifactWrite } from "@caidlc/core";
import { artifactSchemaSql } from "./schema.js";

type ArtifactRow = {
  id: string;
  session_id: string;
  stage: string;
  version: number;
  body: string;
  execution_id: string;
  stage_instance_id: string;
  created_at: Date | string;
  superseded_at: Date | string | null;
  artifact_type: string | null;
  title: string | null;
  props: unknown;
};

const artifactColumns = `id, session_id, stage, version, body, execution_id, stage_instance_id,
  created_at, superseded_at, artifact_type, title, props`;

export class PostgresArtifactStore implements ArtifactStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(artifactSchemaSql);
  }

  async write(input: ArtifactWrite): Promise<Artifact> {
    const write = artifactWriteSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const locked = await client.query("select id from sessions where id = $1 for update", [write.sessionId]);
      if (locked.rowCount === 0) {
        throw new Error(`Unknown session ${write.sessionId}`);
      }
      const superseded = await client.query<{ version: number }>(
        `update artifacts
         set superseded_at = now()
         where session_id = $1 and stage = $2 and superseded_at is null
         returning version`,
        [write.sessionId, write.stage],
      );
      // A restart (ADR 0008) may have retired every version already, so number from the highest stored.
      const stored = await client.query<{ version: number | null }>(
        "select max(version) as version from artifacts where session_id = $1 and stage = $2",
        [write.sessionId, write.stage],
      );
      const previous = Math.max(
        superseded.rows.reduce((max, row) => Math.max(max, row.version), 0),
        Number(stored.rows[0]?.version ?? 0),
      );
      const inserted = await client.query<ArtifactRow>(
        `insert into artifacts (
           id, session_id, stage, version, body, execution_id, stage_instance_id,
           artifact_type, title, props
         ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
         returning ${artifactColumns}`,
        [
          randomUUID(),
          write.sessionId,
          write.stage,
          previous + 1,
          write.body,
          write.executionId,
          write.stageInstanceId,
          write.artifactType ?? null,
          write.title ?? null,
          JSON.stringify(write.props ?? {}),
        ],
      );
      const row = inserted.rows[0];
      if (!row) {
        throw new Error(`Session ${write.sessionId} did not return an artifact`);
      }
      await client.query("commit");
      return toArtifact(row);
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async get(id: string): Promise<Artifact | undefined> {
    const result = await this.pool.query<ArtifactRow>(
      `select ${artifactColumns} from artifacts where id = $1`,
      [id],
    );
    const row = result.rows[0];
    return row ? toArtifact(row) : undefined;
  }

  async currentByStage(sessionId: string, stage: string): Promise<Artifact | undefined> {
    const result = await this.pool.query<ArtifactRow>(
      `select ${artifactColumns}
       from artifacts
       where session_id = $1 and stage = $2 and superseded_at is null`,
      [sessionId, stage],
    );
    const row = result.rows[0];
    return row ? toArtifact(row) : undefined;
  }

  async retireExcept(sessionId: string, keep: readonly string[]): Promise<string[]> {
    const result = await this.pool.query<{ stage: string }>(
      `update artifacts
       set superseded_at = now()
       where session_id = $1 and superseded_at is null and not (stage = any($2::text[]))
       returning stage`,
      [sessionId, [...keep]],
    );
    return [...new Set(result.rows.map((row) => row.stage))].sort();
  }

  async listCurrent(sessionId: string, artifactType?: string): Promise<Artifact[]> {
    const result = await this.pool.query<ArtifactRow>(
      artifactType === undefined
        ? `select ${artifactColumns}
           from artifacts
           where session_id = $1 and superseded_at is null
           order by stage`
        : `select ${artifactColumns}
           from artifacts
           where session_id = $1 and superseded_at is null and artifact_type = $2
           order by stage`,
      artifactType === undefined ? [sessionId] : [sessionId, artifactType],
    );
    return result.rows.map((row) => toArtifact(row));
  }
}

function toArtifact(row: ArtifactRow): Artifact {
  return artifactSchema.parse({
    id: row.id,
    sessionId: row.session_id,
    stage: row.stage,
    version: row.version,
    body: row.body,
    executionId: row.execution_id,
    stageInstanceId: row.stage_instance_id,
    createdAt: toIso(row.created_at),
    supersededAt: row.superseded_at === null ? null : toIso(row.superseded_at),
    artifactType: row.artifact_type,
    title: row.title,
    props: stringProps(row.props),
  });
}

function stringProps(value: unknown): Record<string, string> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const props: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") props[key] = entry;
    else if (entry !== null && entry !== undefined) props[key] = JSON.stringify(entry);
  }
  return props;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("rollback");
  } catch {
    // The connection is released either way. The original error is the one to throw.
  }
}
