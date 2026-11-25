import type { Pool, PoolClient } from "pg";
import {
  executionEventSchema,
  executionHeaderSchema,
  executionOpenSchema,
  executionOutputSchema,
  executionStatusSchema,
  gateStateSchema,
  runtimeSettingsSchema,
  parseBoardAutomation,
  constructionLaneSchema,
  executionMetricSchema,
  integrationWaitSchema,
  deliveryRecordSchema,
  emptyDelivery,
  sensorRunSchema,
  stageReviewRecordSchema,
  stageQuestionSchema,
  stageStateSchema,
  askedQuestionSchema,
  MAX_QUESTION_ROUNDS,
  type AskedQuestion,
  type StageQuestion,
  type ConstructionLane,
  type ConstructionLaneInput,
  type ExecutionMetric,
  type ExecutionMetricInput,
  type IntegrationWait,
  type IntegrationWaitInput,
  type DeliveryRecord,
  type ExecutionEvent,
  type ExecutionHeader,
  type ExecutionOpen,
  type ExecutionOutput,
  type ExecutionStatus,
  type ExecutionStore,
  type GateState,
  type McpCallInput,
  type McpCallRecord,
  type RuntimeSettings,
  type SensorRun,
  type StageReviewRecord,
  type StageState,
} from "@caidlc/core";
import { executionSchemaSql } from "./schema.js";

type HeaderRow = {
  id: string;
  intent_id: string;
  status: string;
  workflow_owner: string;
  workflow_id: string;
  workflow_version: number | string;
  scope_id: string | null;
  space_id: string | null;
  cli: string | null;
  model: string | null;
  park_release_seconds: number | string | null;
  parallelism: number | string | null;
  pr_strategy: string | null;
  automation: unknown;
};

const HEADER_COLUMNS = `id, intent_id, status, workflow_owner, workflow_id, workflow_version, scope_id,
            space_id, cli, model, park_release_seconds, parallelism, pr_strategy, automation`;

type StageRow = {
  execution_id: string;
  stage_instance_id: string;
  stage_id: string;
  status: string;
  attempt: number | string;
};

type GateRow = {
  execution_id: string;
  gate_id: string;
  stage_instance_id: string;
  status: string;
  answer: string | null;
};

type EventRow = {
  execution_id: string;
  seq: number | string;
  at: Date | string;
  type: string;
  payload: unknown;
};

type MetricRow = {
  execution_id: string;
  metric_id: string;
  at: Date | string;
  name: string;
  value: number | string;
  stage_instance_id: string | null;
};

type WaitRow = {
  execution_id: string;
  wait_id: string;
  kind: string;
  status: string;
  next_check_at: Date | string | null;
};

type LaneRow = {
  execution_id: string;
  lane_id: string;
  unit_slug: string;
  status: string;
  depends_on: string[] | null;
  run_id?: string | null;
  branch?: string | null;
  wave?: number | null;
};

type SensorRow = {
  execution_id: string;
  stage_instance_id: string;
  sensor_id: string;
  verdict: string;
  severity: string;
  detail: string;
};

type OutputRow = {
  execution_id: string;
  seq: number | string;
  stage_instance_id: string;
  body: string;
};

export class PostgresExecution implements ExecutionStore {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(executionSchemaSql);
  }

  async open(input: ExecutionOpen): Promise<ExecutionHeader> {
    const parsed = executionOpenSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query(
        `insert into executions (
           id, intent_id, status, workflow_owner, workflow_id, workflow_version, scope_id,
           space_id, cli, model, park_release_seconds, parallelism, pr_strategy, automation
         ) values ($1, $2, 'RUNNING', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13::jsonb)
         on conflict (id) do nothing`,
        [
          parsed.executionId,
          parsed.intentId,
          parsed.workflow.owner,
          parsed.workflow.workflowId,
          parsed.workflow.version,
          parsed.scopeId,
          parsed.spaceId,
          parsed.settings.cli,
          parsed.settings.model,
          parsed.settings.parkReleaseSeconds,
          parsed.settings.parallelism,
          parsed.settings.prStrategy,
          JSON.stringify(parsed.settings.automation),
        ],
      );
      const header = await readHeader(client, parsed.executionId);
      const samePin =
        header.intentId === parsed.intentId &&
        header.workflow.owner === parsed.workflow.owner &&
        header.workflow.workflowId === parsed.workflow.workflowId &&
        header.workflow.version === parsed.workflow.version &&
        header.scopeId === parsed.scopeId;
      if (!samePin) {
        throw new Error(`Execution ${parsed.executionId} already pins a different workflow`);
      }
      if (!sameSnapshot(header, parsed)) {
        throw new Error(`Execution ${parsed.executionId} already records different settings`);
      }
      await client.query("commit");
      return header;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async get(executionId: string): Promise<ExecutionHeader | undefined> {
    const result = await this.pool.query<HeaderRow>(
      `select ${HEADER_COLUMNS}
       from executions
       where id = $1`,
      [executionId],
    );
    const row = result.rows[0];
    return row ? toHeader(row) : undefined;
  }

  async setStatus(executionId: string, status: ExecutionStatus): Promise<void> {
    const parsed = executionStatusSchema.parse(status);
    const updated = await this.pool.query(
      `update executions set status = $2, updated_at = now() where id = $1`,
      [executionId, parsed],
    );
    if (updated.rowCount === 0) {
      throw new Error(`Unknown execution ${executionId}`);
    }
  }

  async putStage(stage: StageState): Promise<void> {
    const parsed = stageStateSchema.parse(stage);
    await this.pool.query(
      `insert into execution_stages (execution_id, stage_instance_id, stage_id, status, attempt)
       values ($1, $2, $3, $4, $5)
       on conflict (execution_id, stage_instance_id) do update
       set stage_id = excluded.stage_id,
           status = excluded.status,
           attempt = excluded.attempt,
           updated_at = now()`,
      [parsed.executionId, parsed.stageInstanceId, parsed.stageId, parsed.status, parsed.attempt],
    );
  }

  async openGate(gate: Omit<GateState, "status" | "answer">): Promise<void> {
    const parsed = gateStateSchema.omit({ status: true, answer: true }).parse(gate);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await client.query(
        `insert into execution_gates (execution_id, gate_id, stage_instance_id, status, answer)
         values ($1, $2, $3, 'PENDING', null)
         on conflict (execution_id, gate_id) do nothing`,
        [parsed.executionId, parsed.gateId, parsed.stageInstanceId],
      );
      const stored = await client.query<GateRow>(
        `select execution_id, gate_id, stage_instance_id, status, answer
         from execution_gates
         where execution_id = $1 and gate_id = $2`,
        [parsed.executionId, parsed.gateId],
      );
      const row = stored.rows[0];
      if (!row) {
        throw new Error(`Execution ${parsed.executionId} did not open gate ${parsed.gateId}`);
      }
      if (row.stage_instance_id !== parsed.stageInstanceId) {
        throw new Error(`Gate ${parsed.gateId} is already open for another stage`);
      }
      await client.query("commit");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async answerGate(executionId: string, gateId: string, answer: string): Promise<void> {
    const text = gateStateSchema.shape.answer.unwrap().parse(answer);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const locked = await client.query<GateRow>(
        `select execution_id, gate_id, stage_instance_id, status, answer
         from execution_gates
         where execution_id = $1 and gate_id = $2
         for update`,
        [executionId, gateId],
      );
      const row = locked.rows[0];
      if (!row) {
        throw new Error(`Unknown gate ${gateId} on execution ${executionId}`);
      }
      if (row.status === "ANSWERED") {
        if (row.answer !== text) {
          throw new Error(`Gate ${gateId} already has a different answer`);
        }
        await client.query("commit");
        return;
      }
      await client.query(
        `update execution_gates
         set status = 'ANSWERED', answer = $3, updated_at = now()
         where execution_id = $1 and gate_id = $2`,
        [executionId, gateId, text],
      );
      await client.query("commit");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async appendOutput(input: Omit<ExecutionOutput, "seq">): Promise<ExecutionOutput> {
    const parsed = executionOutputSchema.omit({ seq: true }).parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await lockExecution(client, parsed.executionId);
      const inserted = await client.query<OutputRow>(
        `insert into execution_outputs (execution_id, seq, stage_instance_id, body)
         select $1, coalesce(max(seq), 0) + 1, $2, $3
         from execution_outputs
         where execution_id = $1
         returning execution_id, seq, stage_instance_id, body`,
        [parsed.executionId, parsed.stageInstanceId, parsed.body],
      );
      const row = inserted.rows[0];
      if (!row) {
        throw new Error(`Execution ${parsed.executionId} did not return an output`);
      }
      await client.query("commit");
      return toOutput(row);
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async appendEvent(executionId: string, type: string, payload: unknown): Promise<ExecutionEvent> {
    const eventType = executionEventSchema.shape.type.parse(type);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await lockExecution(client, executionId);
      const inserted = await client.query<EventRow>(
        `insert into execution_events (execution_id, seq, type, payload)
         select $1, coalesce(max(seq), 0) + 1, $2, $3::jsonb
         from execution_events
         where execution_id = $1
         returning execution_id, seq, at, type, payload`,
        [executionId, eventType, JSON.stringify(payload)],
      );
      const row = inserted.rows[0];
      if (!row) {
        throw new Error(`Execution ${executionId} did not return an event`);
      }
      await client.query("commit");
      return toEvent(row);
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async events(executionId: string): Promise<ExecutionEvent[]> {
    const result = await this.pool.query<EventRow>(
      `select execution_id, seq, at, type, payload
       from execution_events
       where execution_id = $1
       order by seq`,
      [executionId],
    );
    return result.rows.map(toEvent);
  }

  async recordSensor(sensor: SensorRun): Promise<SensorRun> {
    const parsed = sensorRunSchema.parse(sensor);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await lockExecution(client, parsed.executionId);
      await client.query(
        `insert into execution_sensors (
           execution_id, stage_instance_id, sensor_id, verdict, severity, detail
         ) values ($1, $2, $3, $4, $5, $6)
         on conflict (execution_id, stage_instance_id, sensor_id) do nothing`,
        [
          parsed.executionId,
          parsed.stageInstanceId,
          parsed.sensorId,
          parsed.verdict,
          parsed.severity,
          parsed.detail,
        ],
      );
      const stored = await client.query<SensorRow>(
        `select execution_id, stage_instance_id, sensor_id, verdict, severity, detail
         from execution_sensors
         where execution_id = $1 and stage_instance_id = $2 and sensor_id = $3`,
        [parsed.executionId, parsed.stageInstanceId, parsed.sensorId],
      );
      const row = stored.rows[0];
      if (!row) {
        throw new Error(`Execution ${parsed.executionId} did not record sensor ${parsed.sensorId}`);
      }
      const recorded = toSensor(row);
      if (
        recorded.verdict !== parsed.verdict ||
        recorded.severity !== parsed.severity ||
        recorded.detail !== parsed.detail
      ) {
        throw new Error(
          `Execution ${parsed.executionId} already records sensor ${parsed.sensorId}`,
        );
      }
      await client.query("commit");
      return recorded;
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async recordReview(review: StageReviewRecord): Promise<StageReviewRecord> {
    const parsed = stageReviewRecordSchema.parse(review);
    await this.pool.query(
      `insert into execution_reviews (
         execution_id, stage_instance_id, iteration, reviewer, review_class, artifact_type, artifact_version,
         verdict, rule_verdict, findings, prior, summary, body
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12, $13)
       on conflict (execution_id, stage_instance_id, iteration) do nothing`,
      [
        parsed.executionId,
        parsed.stageInstanceId,
        parsed.iteration,
        parsed.reviewer,
        parsed.reviewClass,
        parsed.artifactType,
        parsed.artifactVersion,
        parsed.verdict,
        parsed.ruleVerdict,
        JSON.stringify(parsed.findings),
        JSON.stringify(parsed.prior),
        parsed.summary,
        parsed.body,
      ],
    );
    const stored = (await this.reviews(parsed.executionId)).find(
      (item) => item.stageInstanceId === parsed.stageInstanceId && item.iteration === parsed.iteration,
    );
    if (!stored) throw new Error(`Review ${parsed.stageInstanceId} #${parsed.iteration} was not stored`);
    return stored;
  }

  async reviews(executionId: string): Promise<StageReviewRecord[]> {
    const result = await this.pool.query<{
      execution_id: string;
      stage_instance_id: string;
      iteration: number;
      reviewer: string;
      review_class: string;
      artifact_type: string;
      artifact_version: number;
      verdict: string;
      rule_verdict: string;
      findings: unknown;
      prior: unknown;
      summary: string;
      body: string;
    }>(
      `select execution_id, stage_instance_id, iteration, reviewer, review_class, artifact_type, artifact_version,
              verdict, rule_verdict, findings, prior, summary, body
       from execution_reviews where execution_id = $1 order by stage_instance_id, iteration`,
      [executionId],
    );
    return result.rows.map((row) =>
      stageReviewRecordSchema.parse({
        executionId: row.execution_id,
        stageInstanceId: row.stage_instance_id,
        iteration: row.iteration,
        reviewer: row.reviewer,
        reviewClass: row.review_class,
        artifactType: row.artifact_type,
        artifactVersion: row.artifact_version,
        verdict: row.verdict,
        ruleVerdict: row.rule_verdict,
        findings: row.findings,
        prior: row.prior,
        summary: row.summary,
        body: row.body,
      }),
    );
  }

  async askQuestions(input: {
    executionId: string;
    stageInstanceId: string;
    revision: number;
    questions: readonly AskedQuestion[];
  }): Promise<StageQuestion[]> {
    const asked = input.questions.map((question) => askedQuestionSchema.parse(question));
    const mine = (await this.questions(input.executionId)).filter(
      (item) => item.stageInstanceId === input.stageInstanceId && item.revision === input.revision,
    );
    const latest = mine.reduce((max, item) => Math.max(max, item.round), 0);
    const open = latest > 0 && mine.some((item) => item.round === latest && item.answer === null);
    const round = open ? latest : latest + 1;
    if (round > MAX_QUESTION_ROUNDS) {
      throw new Error(
        `This stage has asked ${MAX_QUESTION_ROUNDS} rounds of questions. Decide what is still open, record the assumption in the artifact, and finish.`,
      );
    }
    let next = mine.filter((item) => item.round === round).length;
    for (const question of asked) {
      next += 1;
      await this.pool.query(
        `insert into execution_questions (execution_id, stage_instance_id, revision, round, question_id, text, choices, recommended, why)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9)`,
        [
          input.executionId,
          input.stageInstanceId,
          input.revision,
          round,
          `Q${next}`,
          question.text,
          JSON.stringify(question.choices),
          question.recommended ?? null,
          question.why ?? null,
        ],
      );
    }
    return (await this.questions(input.executionId)).filter(
      (item) => item.stageInstanceId === input.stageInstanceId && item.revision === input.revision && item.round === round,
    );
  }

  async questions(executionId: string): Promise<StageQuestion[]> {
    const result = await this.pool.query<{
      stage_instance_id: string;
      revision: number;
      round: number;
      question_id: string;
      text: string;
      choices: string[];
      recommended: string | null;
      why: string | null;
      answer: string | null;
    }>(
      `select stage_instance_id, revision, round, question_id, text, choices, recommended, why, answer
       from execution_questions where execution_id = $1
       order by stage_instance_id, revision, round, length(question_id), question_id`,
      [executionId],
    );
    return result.rows.map((row) =>
      stageQuestionSchema.parse({
        executionId,
        stageInstanceId: row.stage_instance_id,
        revision: row.revision,
        round: row.round,
        questionId: row.question_id,
        text: row.text,
        choices: row.choices,
        recommended: row.recommended,
        why: row.why,
        answer: row.answer,
      }),
    );
  }

  async answerQuestions(input: {
    executionId: string;
    stageInstanceId: string;
    revision: number;
    round: number;
    answers: readonly { questionId: string; answer: string }[];
  }): Promise<void> {
    for (const item of input.answers) {
      await this.pool.query(
        `update execution_questions set answer = $6, answered_at = now()
         where execution_id = $1 and stage_instance_id = $2 and revision = $3 and round = $4 and question_id = $5`,
        [input.executionId, input.stageInstanceId, input.revision, input.round, item.questionId, item.answer],
      );
    }
  }

  async saveCliSession(input: {
    executionId: string;
    stageInstanceId: string;
    cliSessionId: string;
    files: readonly { path: string; body: string }[];
  }): Promise<void> {
    await this.pool.query(
      `insert into execution_cli_sessions (execution_id, stage_instance_id, cli_session_id, files)
       values ($1, $2, $3, $4::jsonb)
       on conflict (execution_id, stage_instance_id)
       do update set cli_session_id = excluded.cli_session_id, files = excluded.files, saved_at = now()`,
      [input.executionId, input.stageInstanceId, input.cliSessionId, JSON.stringify(input.files)],
    );
  }

  async cliSession(
    executionId: string,
    stageInstanceId: string,
  ): Promise<{ cliSessionId: string; files: { path: string; body: string }[] } | undefined> {
    const result = await this.pool.query<{ cli_session_id: string; files: { path: string; body: string }[] }>(
      "select cli_session_id, files from execution_cli_sessions where execution_id = $1 and stage_instance_id = $2",
      [executionId, stageInstanceId],
    );
    const row = result.rows[0];
    return row ? { cliSessionId: row.cli_session_id, files: row.files } : undefined;
  }

  async sensors(executionId: string): Promise<SensorRun[]> {
    const result = await this.pool.query<SensorRow>(
      `select execution_id, stage_instance_id, sensor_id, verdict, severity, detail
       from execution_sensors
       where execution_id = $1
       order by stage_instance_id, sensor_id`,
      [executionId],
    );
    return result.rows.map(toSensor);
  }

  async stages(executionId: string): Promise<StageState[]> {
    const result = await this.pool.query<StageRow>(
      `select execution_id, stage_instance_id, stage_id, status, attempt
       from execution_stages
       where execution_id = $1
       order by stage_instance_id`,
      [executionId],
    );
    return result.rows.map(toStage);
  }

  async gates(executionId: string): Promise<GateState[]> {
    const result = await this.pool.query<GateRow>(
      `select execution_id, gate_id, stage_instance_id, status, answer
       from execution_gates
       where execution_id = $1
       order by gate_id`,
      [executionId],
    );
    return result.rows.map(toGate);
  }

  async recordDelivery(executionId: string, record: DeliveryRecord): Promise<void> {
    const parsed = deliveryRecordSchema.parse(record);
    await this.pool.query(
      `insert into execution_delivery (execution_id, body)
       values ($1, $2::jsonb)
       on conflict (execution_id) do update set body = excluded.body`,
      [executionId, JSON.stringify(parsed)],
    );
  }

  async delivery(executionId: string): Promise<DeliveryRecord> {
    const result = await this.pool.query<{ body: unknown }>(
      `select body from execution_delivery where execution_id = $1`,
      [executionId],
    );
    const body = result.rows[0]?.body;
    if (body === undefined) return emptyDelivery();
    return deliveryRecordSchema.parse(body);
  }

  async recordLanes(executionId: string, lanes: readonly ConstructionLaneInput[]): Promise<void> {
    const parsed = lanes.map((lane) => constructionLaneSchema.parse({ ...lane, executionId }));
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await lockExecution(client, executionId);
      await client.query(`delete from execution_lanes where execution_id = $1`, [executionId]);
      for (const lane of parsed) {
        await client.query(
          `insert into execution_lanes (execution_id, lane_id, unit_slug, status, depends_on, run_id, branch, wave)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [lane.executionId, lane.laneId, lane.unitSlug, lane.status, lane.dependsOn, lane.runId, lane.branch, lane.wave],
        );
      }
      await client.query("commit");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async lanes(executionId: string): Promise<ConstructionLane[]> {
    const result = await this.pool.query<LaneRow>(
      `select execution_id, lane_id, unit_slug, status, depends_on, run_id, branch, wave
       from execution_lanes
       where execution_id = $1
       order by lane_id`,
      [executionId],
    );
    return result.rows.map(toLane);
  }

  async setLane(
    executionId: string,
    laneId: string,
    update: { status: ConstructionLane["status"]; runId?: string | null; branch?: string | null; wave?: number | null },
  ): Promise<void> {
    const status = constructionLaneSchema.shape.status.parse(update.status);
    const result = await this.pool.query(
      `update execution_lanes set status = $3,
         run_id = case when $4::boolean then $5 else run_id end,
         branch = case when $6::boolean then $7 else branch end,
         wave = case when $8::boolean then $9::integer else wave end,
         updated_at = now()
       where execution_id = $1 and lane_id = $2`,
      [
        executionId,
        laneId,
        status,
        update.runId !== undefined,
        update.runId ?? null,
        update.branch !== undefined,
        update.branch ?? null,
        update.wave !== undefined,
        update.wave ?? null,
      ],
    );
    if (result.rowCount === 0) throw new Error(`Execution ${executionId} has no lane ${laneId}`);
  }

  async recordWaits(executionId: string, waits: readonly IntegrationWaitInput[]): Promise<void> {
    const parsed = waits.map((wait) => integrationWaitSchema.parse({ ...wait, executionId }));
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await lockExecution(client, executionId);
      await client.query(`delete from execution_waits where execution_id = $1`, [executionId]);
      for (const wait of parsed) {
        await client.query(
          `insert into execution_waits (execution_id, wait_id, kind, status, next_check_at)
           values ($1, $2, $3, $4, $5)`,
          [wait.executionId, wait.waitId, wait.kind, wait.status, wait.nextCheckAt],
        );
      }
      await client.query("commit");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async waits(executionId: string): Promise<IntegrationWait[]> {
    const result = await this.pool.query<WaitRow>(
      `select execution_id, wait_id, kind, status, next_check_at
       from execution_waits
       where execution_id = $1
       order by wait_id`,
      [executionId],
    );
    return result.rows.map(toWait);
  }

  async setWaitStatus(input: { executionId: string; waitId: string; status: IntegrationWait["status"]; nextCheckAt: string | null }): Promise<void> {
    await this.pool.query(
      `update execution_waits set status = $3, next_check_at = $4, updated_at = now()
       where execution_id = $1 and wait_id = $2`,
      [input.executionId, input.waitId, input.status, input.nextCheckAt],
    );
  }

  async dueWaits(now: string, limit: number): Promise<IntegrationWait[]> {
    const result = await this.pool.query<WaitRow>(
      `select execution_id, wait_id, kind, status, next_check_at
       from execution_waits
       where kind = 'PR' and status = 'OPEN' and (next_check_at is null or next_check_at <= $1)
       order by coalesce(next_check_at, updated_at)
       limit $2`,
      [now, limit],
    );
    return result.rows.map(toWait);
  }

  async recordMetrics(executionId: string, metrics: readonly ExecutionMetricInput[]): Promise<void> {
    const parsed = metrics.map((metric) => executionMetricSchema.parse({ ...metric, executionId }));
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await lockExecution(client, executionId);
      await client.query(`delete from execution_metrics where execution_id = $1`, [executionId]);
      for (const metric of parsed) {
        await client.query(
          `insert into execution_metrics (execution_id, metric_id, at, name, value, stage_instance_id)
           values ($1, $2, $3, $4, $5, $6)`,
          [metric.executionId, metric.metricId, metric.at, metric.name, metric.value, metric.stageInstanceId],
        );
      }
      await client.query("commit");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async metrics(executionId: string): Promise<ExecutionMetric[]> {
    const result = await this.pool.query<MetricRow>(
      `select execution_id, metric_id, at, name, value, stage_instance_id
       from execution_metrics
       where execution_id = $1
       order by metric_id`,
      [executionId],
    );
    return result.rows.map(toMetric);
  }

  async recordMcpCall(input: McpCallInput): Promise<void> {
    await this.pool.query(
      `insert into execution_mcp_calls (execution_id, stage_instance_id, tool, target, ok, ms)
       values ($1, $2, $3, $4, $5, $6)`,
      [
        input.executionId,
        input.stageInstanceId,
        input.tool.slice(0, 100),
        input.target === null ? null : input.target.slice(0, 200),
        input.ok,
        Math.max(0, Math.round(input.ms)),
      ],
    );
  }

  async mcpCalls(executionId: string): Promise<McpCallRecord[]> {
    const result = await this.pool.query<{ stage_instance_id: string; tool: string; target: string | null; ok: boolean; ms: number; at: Date }>(
      `select stage_instance_id, tool, target, ok, ms, at from execution_mcp_calls where execution_id = $1 order by id`,
      [executionId],
    );
    return result.rows.map((row) => ({
      executionId,
      stageInstanceId: row.stage_instance_id,
      tool: row.tool,
      target: row.target,
      ok: row.ok,
      ms: row.ms,
      at: row.at.toISOString(),
    }));
  }
}

async function readHeader(client: PoolClient, executionId: string): Promise<ExecutionHeader> {
  const result = await client.query<HeaderRow>(
    `select ${HEADER_COLUMNS}
     from executions
     where id = $1`,
    [executionId],
  );
  const row = result.rows[0];
  if (!row) {
    throw new Error(`Unknown execution ${executionId}`);
  }
  return toHeader(row);
}

async function lockExecution(client: PoolClient, executionId: string): Promise<void> {
  const locked = await client.query("select id from executions where id = $1 for update", [executionId]);
  if (locked.rowCount === 0) {
    throw new Error(`Unknown execution ${executionId}`);
  }
}

function toHeader(row: HeaderRow): ExecutionHeader {
  return executionHeaderSchema.parse({
    executionId: row.id,
    intentId: row.intent_id,
    status: row.status,
    workflow: {
      owner: row.workflow_owner,
      workflowId: row.workflow_id,
      version: Number(row.workflow_version),
    },
    scopeId: row.scope_id,
    spaceId: row.space_id,
    settings: toSettings(row),
  });
}

function toSettings(row: HeaderRow): RuntimeSettings | null {
  if (row.space_id === null) {
    return null;
  }
  return runtimeSettingsSchema.parse({
    cli: row.cli,
    model: row.model,
    parkReleaseSeconds: Number(row.park_release_seconds),
    parallelism: Number(row.parallelism),
    prStrategy: row.pr_strategy,
    automation: parseBoardAutomation(row.automation),
  });
}

function sameSnapshot(header: ExecutionHeader, parsed: ExecutionOpen): boolean {
  return (
    header.spaceId === parsed.spaceId &&
    header.settings !== null &&
    header.settings.cli === parsed.settings.cli &&
    header.settings.model === parsed.settings.model &&
    header.settings.parkReleaseSeconds === parsed.settings.parkReleaseSeconds &&
    header.settings.parallelism === parsed.settings.parallelism &&
    header.settings.prStrategy === parsed.settings.prStrategy &&
    JSON.stringify(header.settings.automation) === JSON.stringify(parsed.settings.automation)
  );
}

function toMetric(row: MetricRow): ExecutionMetric {
  const at = row.at instanceof Date ? row.at.toISOString() : new Date(row.at).toISOString();
  return executionMetricSchema.parse({
    executionId: row.execution_id,
    metricId: row.metric_id,
    name: row.name,
    value: Number(row.value),
    at,
    stageInstanceId: row.stage_instance_id,
  });
}

function toWait(row: WaitRow): IntegrationWait {
  return integrationWaitSchema.parse({
    executionId: row.execution_id,
    waitId: row.wait_id,
    kind: row.kind,
    status: row.status,
    nextCheckAt: row.next_check_at === null ? null : new Date(row.next_check_at).toISOString(),
  });
}

function toLane(row: LaneRow): ConstructionLane {
  return constructionLaneSchema.parse({
    executionId: row.execution_id,
    laneId: row.lane_id,
    unitSlug: row.unit_slug,
    status: row.status,
    dependsOn: row.depends_on ?? [],
    runId: row.run_id ?? null,
    branch: row.branch ?? null,
    wave: row.wave ?? null,
  });
}

function toSensor(row: SensorRow): SensorRun {
  return sensorRunSchema.parse({
    executionId: row.execution_id,
    stageInstanceId: row.stage_instance_id,
    sensorId: row.sensor_id,
    verdict: row.verdict,
    severity: row.severity,
    detail: row.detail,
  });
}

function toStage(row: StageRow): StageState {
  return stageStateSchema.parse({
    executionId: row.execution_id,
    stageInstanceId: row.stage_instance_id,
    stageId: row.stage_id,
    status: row.status,
    attempt: Number(row.attempt),
  });
}

function toGate(row: GateRow): GateState {
  return gateStateSchema.parse({
    executionId: row.execution_id,
    gateId: row.gate_id,
    stageInstanceId: row.stage_instance_id,
    status: row.status,
    answer: row.answer,
  });
}

function toOutput(row: OutputRow): ExecutionOutput {
  return executionOutputSchema.parse({
    executionId: row.execution_id,
    seq: Number(row.seq),
    stageInstanceId: row.stage_instance_id,
    body: row.body,
  });
}

function toEvent(row: EventRow): ExecutionEvent {
  const at = row.at instanceof Date ? row.at.toISOString() : new Date(row.at).toISOString();
  return executionEventSchema.parse({
    executionId: row.execution_id,
    seq: Number(row.seq),
    at,
    type: row.type,
    payload: row.payload,
  });
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("rollback");
  } catch {
    // The connection is released either way. The original error is the one to throw.
  }
}
