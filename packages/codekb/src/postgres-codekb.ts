import type { Pool, PoolClient } from "pg";
import {
  codekbListingSchema,
  codekbPublishSchema,
  codekbRepoSchema,
  codekbSlugs,
  codekbStageSchema,
  codekbStoreSchema,
  focusCodekb,
  type Codekb,
  type CodekbDocument,
  type CodekbListing,
  type CodekbPublication,
  type CodekbPublish,
  type CodekbSlug,
  type CodekbStage,
  type CodekbStore,
} from "@caidlc/core";
import { codekbSchemaSql } from "./schema.js";

type StagedRow = {
  repo: string;
  slug: string;
  body: string;
};

type StoreRow = {
  repo: string;
  generation: number | string;
  intent_id: string;
  execution_id: string;
  stage_instance_id: string;
};

type DocumentRow = {
  slug: string;
  body: string;
};

export class PostgresCodekb implements Codekb {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(codekbSchemaSql);
  }

  async stage(input: CodekbStage): Promise<void> {
    const parsed = codekbStageSchema.parse(input);
    await this.pool.query(
      `insert into codekb_staged (intent_id, repo, slug, body)
       values ($1, $2, $3, $4)
       on conflict (intent_id, repo, slug) do update set body = excluded.body`,
      [parsed.intentId, parsed.repo, parsed.slug, parsed.body],
    );
  }

  async get(spaceId: string, repo: string): Promise<CodekbStore | undefined> {
    const parsedSpace = codekbPublishSchema.shape.spaceId.parse(spaceId);
    const parsedRepo = codekbRepoSchema.parse(repo);
    const result = await this.pool.query<StoreRow & DocumentRow>(
      `select stores.repo, stores.generation, stores.intent_id, stores.execution_id, stores.stage_instance_id,
              documents.slug, documents.body
       from codekb_stores stores
       join codekb_documents documents
         on documents.space_id = stores.space_id and documents.repo = stores.repo
       where stores.space_id = $1 and stores.repo = $2`,
      [parsedSpace, parsedRepo],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return codekbStoreSchema.parse({
      spaceId: parsedSpace,
      repo: row.repo,
      generation: Number(row.generation),
      intentId: row.intent_id,
      executionId: row.execution_id,
      stageInstanceId: row.stage_instance_id,
      documents: inSlugOrder(result.rows),
    });
  }

  async list(spaceId: string): Promise<CodekbListing[]> {
    const parsedSpace = codekbPublishSchema.shape.spaceId.parse(spaceId);
    const result = await this.pool.query<{ repo: string; generation: number | string }>(
      `select repo, generation from codekb_stores where space_id = $1 order by repo`,
      [parsedSpace],
    );
    return result.rows.map((row) =>
      codekbListingSchema.parse({ repo: row.repo, generation: Number(row.generation) }),
    );
  }

  async publish(input: CodekbPublish): Promise<CodekbPublication[]> {
    const parsed = codekbPublishSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const staged = await client.query<StagedRow>(
        `select repo, slug, body from codekb_staged where intent_id = $1 order by repo, slug`,
        [parsed.intentId],
      );
      const published: CodekbPublication[] = [];
      for (const [repo, documents] of grouped(staged.rows)) {
        const storedRows = await client.query<{ slug: string; body: string }>(
          `select slug, body from codekb_documents where space_id = $1 and repo = $2`,
          [parsed.spaceId, repo],
        );
        const focused = focusCodekb(
          storedRows.rows.map((row) => ({ slug: row.slug as CodekbSlug, body: row.body })),
          documents,
        );
        if (!focused.complete) continue;
        await client.query("select pg_advisory_xact_lock(hashtextextended($1::text, 0))", [
          `${parsed.spaceId}:${repo}`,
        ]);
        const existing = await client.query<{ generation: number | string }>(
          `select generation from codekb_stores where space_id = $1 and repo = $2`,
          [parsed.spaceId, repo],
        );
        const currentGeneration = existing.rows[0]?.generation;
        if (currentGeneration !== undefined && !focused.changed) {
          await client.query(`delete from codekb_staged where intent_id = $1 and repo = $2`, [
            parsed.intentId,
            repo,
          ]);
          published.push({ repo, generation: Number(currentGeneration) });
          continue;
        }
        const replaced = await client.query<{ generation: number | string }>(
          `insert into codekb_stores (
             space_id, repo, generation, intent_id, execution_id, stage_instance_id
           ) values ($1, $2, 1, $3, $4, $5)
           on conflict (space_id, repo) do update
           set generation = codekb_stores.generation + 1,
               intent_id = excluded.intent_id,
               execution_id = excluded.execution_id,
               stage_instance_id = excluded.stage_instance_id,
               published_at = now()
           returning generation`,
          [parsed.spaceId, repo, parsed.intentId, parsed.executionId, parsed.stageInstanceId],
        );
        const generation = replaced.rows[0]?.generation;
        if (generation === undefined) {
          throw new Error(`Code knowledge base ${repo} was not stored`);
        }
        for (const document of focused.documents) {
          if (!document.changed && currentGeneration !== undefined) continue;
          await client.query(
            `insert into codekb_documents (space_id, repo, slug, body)
             values ($1, $2, $3, $4)
             on conflict (space_id, repo, slug) do update set body = excluded.body`,
            [parsed.spaceId, repo, document.slug, document.body],
          );
        }
        await client.query(`delete from codekb_staged where intent_id = $1 and repo = $2`, [
          parsed.intentId,
          repo,
        ]);
        published.push({ repo, generation: Number(generation) });
      }
      await client.query("commit");
      return published;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}

function grouped(rows: readonly StagedRow[]): Map<string, CodekbDocument[]> {
  const byRepo = new Map<string, CodekbDocument[]>();
  for (const row of rows) {
    const documents = byRepo.get(row.repo) ?? [];
    documents.push({ slug: row.slug as CodekbSlug, body: row.body });
    byRepo.set(row.repo, documents);
  }
  return byRepo;
}

function inSlugOrder(documents: readonly { slug: string; body: string }[]): CodekbDocument[] {
  const bySlug = new Map(documents.map((document) => [document.slug, document.body]));
  return codekbSlugs.map((slug) => ({ slug, body: bySlug.get(slug) ?? "" }));
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("rollback");
  } catch {
    // The connection is released either way. The original error is the one to throw.
  }
}
