import type { PoolClient } from "pg";
import { sweepAttachments } from "./attachments.js";

/**
 * Deleting intents and spaces (slice 38, as the sample): an intent's runs, their records, artifacts, knowledge
 * graph, discussions, notifications and engine runs; a space's intents, drafts, members, bindings, keys and
 * memory. Git branches already pushed stay in the repository. The caller holds the transaction and has already
 * refused or cancelled anything still running. A table this install has not created is passed over.
 *
 * Kept on purpose: the space's code knowledge base and domain knowledge, which later runs read; deleting the
 * space removes those too.
 */

type Ids = readonly string[];

async function present(client: PoolClient, table: string): Promise<boolean> {
  const result = await client.query<{ found: string | null }>("select to_regclass($1)::text as found", [table]);
  return result.rows[0]?.found !== null && result.rows[0]?.found !== undefined;
}

async function remove(client: PoolClient, table: string, where: string, values: unknown[]): Promise<number> {
  if (!(await present(client, table))) return 0;
  const result = await client.query(`delete from ${table} where ${where}`, values);
  return result.rowCount ?? 0;
}

/** Every run of these intents (a restart chain shares its intent), and their lane runs. */
export async function runsOfIntents(client: PoolClient, sessionIds: Ids): Promise<{ runs: string[]; lanes: string[] }> {
  if (sessionIds.length === 0) return { runs: [], lanes: [] };
  const runs = (await client.query<{ id: string }>("select id from executions where intent_id::text = any($1)", [sessionIds])).rows.map(
    (row) => row.id,
  );
  const lanes = new Set<string>();
  if (runs.length > 0 && (await present(client, "execution_lanes"))) {
    const current = await client.query<{ run_id: string }>("select run_id from execution_lanes where execution_id = any($1) and run_id is not null", [runs]);
    for (const row of current.rows) lanes.add(row.run_id);
  }
  // A lane retried or revised ran before under another run id, kept only on its lane-started record.
  if (runs.length > 0 && (await present(client, "execution_events"))) {
    const started = await client.query<{ run_id: string | null }>(
      "select payload->>'runId' as run_id from execution_events where execution_id = any($1) and type = 'lane-started'",
      [runs],
    );
    for (const row of started.rows) if (row.run_id) lanes.add(row.run_id);
  }
  return { runs, lanes: [...lanes] };
}

/** Deletes these intents and everything recorded for them. Returns how many runs went. */
export async function purgeIntents(client: PoolClient, sessionIds: Ids): Promise<{ runs: number }> {
  if (sessionIds.length === 0) return { runs: 0 };
  const { runs, lanes } = await runsOfIntents(client, sessionIds);

  // Discussions: reads and messages before their threads.
  if (runs.length > 0 && (await present(client, "discussion_threads"))) {
    const threads = (await client.query<{ id: string }>("select id::text as id from discussion_threads where execution_id = any($1)", [runs])).rows.map(
      (row) => row.id,
    );
    await remove(client, "discussion_reads", "thread_id::text = any($1)", [threads]);
    if (await present(client, "discussion_events")) {
      await remove(client, "discussion_events", "thread_id::text = any($1) or execution_id = any($2)", [threads, runs]);
    }
    await remove(client, "discussion_messages", "thread_id::text = any($1) or execution_id = any($2)", [threads, runs]);
    await remove(client, "discussion_threads", "id::text = any($1)", [threads]);
  }

  // The knowledge graph, then the artifacts it projects.
  const artifacts = (await present(client, "artifacts"))
    ? (
        await client.query<{ id: string }>("select id::text as id from artifacts where session_id::text = any($1) or execution_id = any($2)", [
          sessionIds,
          runs,
        ])
      ).rows.map((row) => row.id)
    : [];
  await remove(client, "graph_items", "artifact_id::text = any($1)", [artifacts]);
  await remove(client, "graph_sections", "artifact_id::text = any($1)", [artifacts]);
  await remove(client, "graph_heads", "intent_id::text = any($1) or execution_id = any($2) or artifact_id::text = any($3)", [
    sessionIds,
    runs,
    artifacts,
  ]);
  await remove(client, "graph_edges", "intent_id::text = any($1)", [sessionIds]);
  await remove(client, "graph_links", "intent_id::text = any($1)", [sessionIds]);
  await remove(client, "artifacts", "id::text = any($1)", [artifacts]);

  // The runs' own records.
  for (const table of [
    "execution_cli_sessions",
    "execution_delivery",
    "execution_events",
    "execution_gates",
    "execution_lanes",
    "execution_mcp_calls",
    "execution_metrics",
    "execution_outputs",
    "execution_questions",
    "execution_reviews",
    "execution_sensors",
    "execution_stages",
    "execution_waits",
    "learning_candidates",
  ]) {
    await remove(client, table, "execution_id = any($1)", [runs]);
  }
  await remove(client, "stage_diaries", "execution_id = any($1) or intent_id::text = any($2)", [runs, sessionIds]);
  await remove(client, "codekb_staged", "intent_id::text = any($1)", [sessionIds]);
  await remove(client, "notifications", "run_id = any($1)", [runs]);
  if (await present(client, "intent_drafts")) {
    const drafts = (await client.query<{ id: string }>("select id::text as id from intent_drafts where run_id = any($1)", [runs])).rows.map((row) => row.id);
    await remove(client, "draft_doc_updates", "draft_id::text = any($1)", [drafts]);
    await remove(client, "intent_drafts", "id::text = any($1)", [drafts]);
  }
  // The engine's runs hold each run's input, the intent text among it.
  await remove(client, "workflow_runs", "id = any($1)", [[...runs, ...lanes]]);
  await remove(client, "executions", "id = any($1)", [runs]);
  await remove(client, "events", "session_id::text = any($1)", [sessionIds]);
  await remove(client, "sessions", "id::text = any($1)", [sessionIds]);
  // Attachment text (slice 45) that nothing refers to any more.
  await sweepAttachments(client);
  return { runs: runs.length };
}

/** Deletes a space and everything in it: its intents, then what belongs to the space itself. */
export async function purgeSpace(client: PoolClient, spaceId: string): Promise<{ intents: number; runs: number }> {
  const sessions = (
    await client.query<{ intent_id: string }>("select distinct intent_id::text as intent_id from executions where space_id = $1", [spaceId])
  ).rows.map((row) => row.intent_id);
  const { runs } = await purgeIntents(client, sessions);
  const space = [spaceId];
  if (await present(client, "discussion_threads")) {
    const threads = (await client.query<{ id: string }>("select id::text as id from discussion_threads where space_id = $1", [spaceId])).rows.map(
      (row) => row.id,
    );
    await remove(client, "discussion_reads", "thread_id::text = any($1)", [threads]);
    if (await present(client, "discussion_events")) await remove(client, "discussion_events", "thread_id::text = any($1)", [threads]);
    await remove(client, "discussion_messages", "thread_id::text = any($1)", [threads]);
    await remove(client, "discussion_threads", "id::text = any($1)", [threads]);
  }
  if (await present(client, "intent_drafts")) {
    const drafts = (await client.query<{ id: string }>("select id::text as id from intent_drafts where space_id = $1", [spaceId])).rows.map((row) => row.id);
    await remove(client, "draft_doc_updates", "draft_id::text = any($1)", [drafts]);
    await remove(client, "intent_drafts", "id::text = any($1)", [drafts]);
  }
  for (const table of [
    "notifications",
    "space_trackers",
    "space_repositories",
    "space_members",
    "space_memory",
    "memory_templates",
    "domain_knowledge",
    "codekb_documents",
    "codekb_stores",
  ]) {
    await remove(client, table, "space_id::text = any($1)", [space]);
  }
  await remove(client, "credentials", "level = 'space' and owner_id = $1", [spaceId]);
  await remove(client, "attachment_bodies", "space_id = $1", [spaceId]);
  await remove(client, "spaces", "id = $1", [spaceId]);
  return { intents: sessions.length, runs };
}
