import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool, PoolClient } from "pg";
import {
  appendPracticeLine,
  candidateIdFor,
  diaryListingSchema,
  diarySchema,
  diaryStageIdSchema,
  diaryWriteSchema,
  learningCandidateSchema,
  learningProposalSchema,
  memoryDocumentSchema,
  memoryFileSchema,
  memoryFiles,
  memoryListingSchema,
  memoryWriteSchema,
  practiceAppendSchema,
  practiceLine,
  practiceMarker,
  type Diary,
  type DiaryListing,
  type DiaryWrite,
  type LearningCandidate,
  type LearningProposal,
  type Memory,
  type MemoryDocument,
  type MemoryFile,
  type MemoryListing,
  type MemoryWrite,
  type PracticeAppend,
} from "@caidlc/core";
import { memorySchemaSql } from "./schema.js";

type MemoryRow = {
  file: string;
  body: string;
  intent_id: string | null;
  execution_id: string | null;
  stage_instance_id: string | null;
};

type DiaryRow = {
  stage_id: string;
  body: string;
  execution_id: string;
  stage_instance_id: string;
};

const seeds = readSeeds();

function readSeeds(): Record<MemoryFile, string> {
  const directory = join(dirname(fileURLToPath(import.meta.url)), "../seed");
  const loaded = {} as Record<MemoryFile, string>;
  for (const file of memoryFiles) {
    const body = readFileSync(join(directory, file), "utf8");
    if (body.length === 0) throw new Error(`Memory seed ${file} is empty`);
    loaded[file] = body;
  }
  return loaded;
}

export class PostgresMemory implements Memory {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(memorySchemaSql);
  }

  async ensure(spaceId: string): Promise<void> {
    const parsedSpace = memoryWriteSchema.shape.spaceId.parse(spaceId);
    await this.pool.query(
      `insert into space_memory (space_id, file, body)
       select $1, seed.file, seed.body
       from (values ('org.md', $2::text), ('team.md', $3::text), ('project.md', $4::text))
         as seed(file, body)
       on conflict (space_id, file) do nothing`,
      [parsedSpace, seeds["org.md"], seeds["team.md"], seeds["project.md"]],
    );
  }

  async list(spaceId: string): Promise<MemoryListing[]> {
    await this.ensure(spaceId);
    const parsedSpace = memoryWriteSchema.shape.spaceId.parse(spaceId);
    const result = await this.pool.query<{ file: string }>(
      `select file from space_memory
       where space_id = $1
       order by case file when 'org.md' then 1 when 'team.md' then 2 else 3 end`,
      [parsedSpace],
    );
    return result.rows.map((row) => memoryListingSchema.parse({ file: row.file }));
  }

  async get(spaceId: string, file: string): Promise<MemoryDocument | undefined> {
    await this.ensure(spaceId);
    const parsedSpace = memoryWriteSchema.shape.spaceId.parse(spaceId);
    const parsedFile = memoryFileSchema.parse(file);
    const result = await this.pool.query<MemoryRow>(
      `select file, body, intent_id, execution_id, stage_instance_id
       from space_memory
       where space_id = $1 and file = $2`,
      [parsedSpace, parsedFile],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return memoryDocumentSchema.parse({
      spaceId: parsedSpace,
      file: row.file,
      body: row.body,
      intentId: row.intent_id,
      executionId: row.execution_id,
      stageInstanceId: row.stage_instance_id,
    });
  }

  async record(input: MemoryWrite): Promise<void> {
    const parsed = memoryWriteSchema.parse(input);
    await this.ensure(parsed.spaceId);
    await this.pool.query(
      `insert into space_memory (
         space_id, file, body, intent_id, execution_id, stage_instance_id
       ) values ($1, $2, $3, $4, $5, $6)
       on conflict (space_id, file) do update
       set body = excluded.body,
           intent_id = excluded.intent_id,
           execution_id = excluded.execution_id,
           stage_instance_id = excluded.stage_instance_id,
           updated_at = now()`,
      [parsed.spaceId, parsed.file, parsed.body, parsed.intentId, parsed.executionId, parsed.stageInstanceId],
    );
  }

  async listDiaries(intentId: string): Promise<DiaryListing[]> {
    const parsedIntent = diaryWriteSchema.shape.intentId.parse(intentId);
    const result = await this.pool.query<{ stage_id: string }>(
      `select stage_id from stage_diaries where intent_id = $1 order by stage_id`,
      [parsedIntent],
    );
    return result.rows.map((row) => diaryListingSchema.parse({ stageId: row.stage_id }));
  }

  async getDiary(intentId: string, stageId: string): Promise<Diary | undefined> {
    const parsedIntent = diaryWriteSchema.shape.intentId.parse(intentId);
    const parsedStage = diaryStageIdSchema.parse(stageId);
    const result = await this.pool.query<DiaryRow>(
      `select stage_id, body, execution_id, stage_instance_id
       from stage_diaries
       where intent_id = $1 and stage_id = $2`,
      [parsedIntent, parsedStage],
    );
    const row = result.rows[0];
    if (!row) return undefined;
    return diarySchema.parse({
      intentId: parsedIntent,
      stageId: row.stage_id,
      body: row.body,
      executionId: row.execution_id,
      stageInstanceId: row.stage_instance_id,
    });
  }

  async recordDiary(input: DiaryWrite): Promise<void> {
    const parsed = diaryWriteSchema.parse(input);
    await this.pool.query(
      `insert into stage_diaries (
         intent_id, stage_id, body, execution_id, stage_instance_id
       ) values ($1, $2, $3, $4, $5)
       on conflict (intent_id, stage_id) do update
       set body = excluded.body,
           execution_id = excluded.execution_id,
           stage_instance_id = excluded.stage_instance_id,
           updated_at = now()`,
      [parsed.intentId, parsed.stageId, parsed.body, parsed.executionId, parsed.stageInstanceId],
    );
  }

  async proposeLearning(input: LearningProposal): Promise<LearningCandidate> {
    const proposed = learningProposalSchema.parse(input);
    const candidate = learningCandidateSchema.parse({
      ...proposed,
      candidateId: candidateIdFor(proposed.text),
    });
    await this.pool.query(
      `insert into learning_candidates (
         execution_id, stage_instance_id, stage_id, candidate_id, heading, text
       ) values ($1, $2, $3, $4, $5, $6)
       on conflict (execution_id, stage_instance_id, candidate_id) do nothing`,
      [
        candidate.executionId,
        candidate.stageInstanceId,
        candidate.stageId,
        candidate.candidateId,
        candidate.heading,
        candidate.text,
      ],
    );
    const stored = await this.pool.query<CandidateRow>(
      `select execution_id, stage_instance_id, stage_id, candidate_id, heading, text
       from learning_candidates
       where execution_id = $1 and stage_instance_id = $2 and candidate_id = $3`,
      [candidate.executionId, candidate.stageInstanceId, candidate.candidateId],
    );
    const row = stored.rows[0];
    if (!row) {
      throw new Error(`Execution ${candidate.executionId} did not record learning ${candidate.candidateId}`);
    }
    const recorded = learningCandidateSchema.parse({
      executionId: row.execution_id,
      stageInstanceId: row.stage_instance_id,
      stageId: row.stage_id,
      candidateId: row.candidate_id,
      heading: row.heading,
      text: row.text,
    });
    if (
      recorded.text !== candidate.text ||
      recorded.heading !== candidate.heading ||
      recorded.stageId !== candidate.stageId
    ) {
      throw new Error(`Execution ${candidate.executionId} already records learning ${candidate.candidateId}`);
    }
    return recorded;
  }

  async learningCandidates(executionId: string, stageInstanceId: string): Promise<LearningCandidate[]> {
    const result = await this.pool.query<CandidateRow>(
      `select execution_id, stage_instance_id, stage_id, candidate_id, heading, text
       from learning_candidates
       where execution_id = $1 and stage_instance_id = $2
       order by candidate_id`,
      [executionId, stageInstanceId],
    );
    return result.rows.map((row) =>
      learningCandidateSchema.parse({
        executionId: row.execution_id,
        stageInstanceId: row.stage_instance_id,
        stageId: row.stage_id,
        candidateId: row.candidate_id,
        heading: row.heading,
        text: row.text,
      }),
    );
  }

  async appendPractice(input: PracticeAppend): Promise<{ appended: boolean }> {
    const parsed = practiceAppendSchema.parse(input);
    await this.ensure(parsed.spaceId);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const current = await client.query<{ body: string }>(
        `select body from space_memory where space_id = $1 and file = $2 for update`,
        [parsed.spaceId, parsed.file],
      );
      const body = current.rows[0]?.body;
      if (typeof body !== "string") {
        throw new Error(`Memory ${parsed.file} is not in the space`);
      }
      const marker = practiceMarker(parsed.intentId, parsed.stageId, parsed.text);
      const line = practiceLine(parsed.text, parsed.learnedOn, marker);
      const next = appendPracticeLine(body, parsed.heading, line, marker);
      if (next === body) {
        await client.query("commit");
        return { appended: false };
      }
      await client.query(
        `update space_memory
         set body = $3, intent_id = $4, execution_id = $5, stage_instance_id = $6, updated_at = now()
         where space_id = $1 and file = $2`,
        [parsed.spaceId, parsed.file, next, parsed.intentId, parsed.executionId, parsed.stageInstanceId],
      );
      await client.query("commit");
      return { appended: true };
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async ensureTemplates(spaceId: string, templates: readonly { id: string; body: string }[]): Promise<void> {
    const parsedSpace = memoryWriteSchema.shape.spaceId.parse(spaceId);
    for (const template of templates) {
      if (template.id.length === 0 || template.body.length === 0) continue;
      await this.pool.query(
        `insert into memory_templates (space_id, template_id, body)
         values ($1, $2, $3)
         on conflict (space_id, template_id) do nothing`,
        [parsedSpace, template.id, template.body],
      );
    }
  }

  async templates(spaceId: string): Promise<{ id: string; body: string }[]> {
    const parsedSpace = memoryWriteSchema.shape.spaceId.parse(spaceId);
    const result = await this.pool.query<{ template_id: string; body: string }>(
      `select template_id, body from memory_templates where space_id = $1 order by template_id`,
      [parsedSpace],
    );
    return result.rows.map((row) => ({ id: row.template_id, body: row.body }));
  }
}

type CandidateRow = {
  execution_id: string;
  stage_instance_id: string;
  stage_id: string;
  candidate_id: string;
  heading: string;
  text: string;
};

async function rollback(client: PoolClient): Promise<void> {
  await client.query("rollback").catch(() => undefined);
}
