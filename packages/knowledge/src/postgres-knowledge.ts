import type { Pool } from "pg";
import {
  knowledgeDocumentSchema,
  knowledgeListingSchema,
  knowledgePathSchema,
  knowledgeWriteSchema,
  type DomainKnowledge,
  type KnowledgeDocument,
  type KnowledgeListing,
  type KnowledgeWrite,
} from "@caidlc/core";
import { knowledgeSchemaSql } from "./schema.js";

type DocumentRow = {
  path: string;
  body: string;
  intent_id: string;
  execution_id: string;
  stage_instance_id: string;
};

export class PostgresDomainKnowledge implements DomainKnowledge {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(knowledgeSchemaSql);
  }

  async list(spaceId: string): Promise<KnowledgeListing[]> {
    const parsedSpace = knowledgeWriteSchema.shape.spaceId.parse(spaceId);
    const result = await this.pool.query<{ path: string }>(
      `select path from domain_knowledge where space_id = $1 order by path`,
      [parsedSpace],
    );
    return result.rows.map((row) => knowledgeListingSchema.parse({ path: row.path }));
  }

  async get(spaceId: string, path: string): Promise<KnowledgeDocument | undefined> {
    const parsedSpace = knowledgeWriteSchema.shape.spaceId.parse(spaceId);
    const parsedPath = knowledgePathSchema.parse(path);
    const result = await this.pool.query<DocumentRow>(
      `select path, body, intent_id, execution_id, stage_instance_id
       from domain_knowledge
       where space_id = $1 and path = $2`,
      [parsedSpace, parsedPath],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return knowledgeDocumentSchema.parse({
      spaceId: parsedSpace,
      path: row.path,
      body: row.body,
      intentId: row.intent_id,
      executionId: row.execution_id,
      stageInstanceId: row.stage_instance_id,
    });
  }

  async record(input: KnowledgeWrite): Promise<void> {
    const parsed = knowledgeWriteSchema.parse(input);
    await this.pool.query(
      `insert into domain_knowledge (
         space_id, path, body, intent_id, execution_id, stage_instance_id
       ) values ($1, $2, $3, $4, $5, $6)
       on conflict (space_id, path) do update
       set body = excluded.body,
           intent_id = excluded.intent_id,
           execution_id = excluded.execution_id,
           stage_instance_id = excluded.stage_instance_id,
           updated_at = now()`,
      [parsed.spaceId, parsed.path, parsed.body, parsed.intentId, parsed.executionId, parsed.stageInstanceId],
    );
  }
}
