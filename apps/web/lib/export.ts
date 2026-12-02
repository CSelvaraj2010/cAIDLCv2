import "server-only"

import { createHmac, timingSafeEqual } from "node:crypto"
import {
  RECORD_DIR,
  SYSTEM_WORKFLOW_ID,
  catalogOwnerSchema,
  aidlcStateFile,
  auditTrail,
  exportManifest,
  harnessLayouts,
  safeRepositoryUrl,
  upstreamEvent,
  zipStore,
  type ExportFile,
  type Harness,
  type StateStage,
} from "@caidlc/core"
import { redactedDetail } from "@/lib/audit"
import { catalog } from "@/lib/catalog"
import { pool } from "@/lib/db"
import { graphOf, restartChainOf } from "@/lib/observe"
import { PHASES } from "@/lib/phase"
import { sessionHeader, stagesOf } from "@/lib/session"
import { spaceStore } from "@/lib/settings"

/** A download link lasts this long (the sample's 15 minutes). */
export const EXPORT_LINK_MS = 15 * 60 * 1000

function linkKey(): string {
  const key = process.env.CAIDLC_SECRET_KEY ?? process.env.WORKOS_COOKIE_PASSWORD
  if (!key) throw new Error("Set CAIDLC_SECRET_KEY on the platform before exporting.")
  return key
}

function signature(runId: string, harness: Harness, expires: number): string {
  return createHmac("sha256", linkKey()).update(`export:${runId}:${harness}:${expires}`).digest("base64url")
}

/** A short-lived download path for one run and harness. The route still checks the viewer is a member. */
export function signedExportPath(runId: string, harness: Harness, now = Date.now()): { path: string; expires: number } {
  const expires = now + EXPORT_LINK_MS
  const query = new URLSearchParams({ harness, expires: String(expires), sig: signature(runId, harness, expires) })
  return { path: `/intents/${encodeURIComponent(runId)}/export?${query.toString()}`, expires }
}

/** Whether a link is genuine and not expired. */
export function verifyExportLink(runId: string, harness: Harness, expires: number, sig: string, now = Date.now()): boolean {
  if (!Number.isFinite(expires) || expires < now || expires > now + EXPORT_LINK_MS) return false
  const expected = Buffer.from(signature(runId, harness, expires))
  const given = Buffer.from(sig)
  return expected.length === given.length && timingSafeEqual(expected, given)
}

type EventRow = { seq: number; at: Date; type: string; payload: Record<string, unknown> }

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 80) || "artifact"
}

/**
 * The intent's workspace as a ZIP for one CLI (slice 23). A running run exports its latest completed
 * checkpoint: only artifacts of stages that finished. Never included: source, credentials, the stage
 * in progress, or raw agent logs.
 */
export async function buildWorkspaceExport(runId: string, harness: Harness): Promise<{ zip: Buffer; fileName: string }> {
  const header = await sessionHeader(runId)
  if (!header) throw new Error("This run no longer exists.")
  const layout = harnessLayouts[harness]
  const exportedAt = new Date().toISOString()
  const running = header.rawStatus === "RUNNING"
  const checkpoint = running ? "latest completed checkpoint" : "current state"

  const [{ stages }, events, intent, executionRow, lanes] = await Promise.all([
    stagesOf(runId),
    pool().query<EventRow>("select seq, at, type, payload from execution_events where execution_id = $1 order by seq", [runId]),
    pool().query<{ intent_id: string }>("select intent_id from executions where id = $1", [runId]),
    pool().query<{
      workflow_owner: string
      workflow_id: string
      workflow_version: number
      scope_id: string | null
      cli: string | null
      model: string | null
      park_release_seconds: number | null
      parallelism: number | null
      pr_strategy: string | null
      automation: unknown
    }>(
      "select workflow_owner, workflow_id, workflow_version, scope_id, cli, model, park_release_seconds, parallelism, pr_strategy, automation from executions where id = $1",
      [runId],
    ),
    pool().query<{ lane_id: string; unit_slug: string; status: string; depends_on: string[] }>(
      "select lane_id, unit_slug, status, depends_on from execution_lanes where execution_id = $1 order by lane_id",
      [runId],
    ),
  ])
  const sessionId = intent.rows[0]?.intent_id
  if (!sessionId) throw new Error("This run has no intent record.")
  const stagePhase = new Map(stages.map((stage) => [stage.stageId, stage.phaseId]))
  // By instance key, so a lane stage (`code-generation--u1-api`) counts only once that lane finished.
  const finished = new Set(stages.filter((stage) => stage.status === "SUCCEEDED").map((stage) => stage.key))
  const skippedReason = new Map<string, string>()
  for (const event of events.rows) {
    if (event.type === "stage-skipped" && typeof event.payload.stageId === "string") {
      skippedReason.set(event.payload.stageId, String(event.payload.reason ?? "scope"))
    }
  }

  const files: ExportFile[] = []
  const record = (path: string, data: string) => files.push({ path: `${RECORD_DIR}/${path}`, data })

  // Workflow state and its continuation point.
  const stateStages: StateStage[] = stages.map((stage) => ({
    stageId: stage.stageId,
    phaseId: stage.phaseId,
    status: stage.status,
    execute: stage.status !== "SKIPPED",
    skipReason: stage.status === "SKIPPED" ? (skippedReason.get(stage.stageId) ?? "scope") : null,
  }))
  record(
    "aidlc-state.md",
    aidlcStateFile({
      intentText: header.text,
      scopeId: header.scopeId,
      startedAt: header.startedAt,
      depth: null,
      testStrategy: null,
      phases: PHASES,
      stages: stateStages,
      runStatus: header.rawStatus,
      checkpoint,
      revisionCount: events.rows.filter((event) => event.type === "stage-revision-requested").length,
      exportedAt,
    }),
  )
  record("project-description.json", `${JSON.stringify(header.text)}\n`)

  // Completed artifacts, in upstream's <record>/<phase>/<stage>/ folders.
  const artifacts = await pool().query<{ stage: string; version: number; body: string; artifact_type: string | null; stage_instance_id: string | null }>(
    "select stage, version, body, artifact_type, stage_instance_id from artifacts where session_id = $1 and superseded_at is null order by stage",
    [sessionId],
  )
  const written = new Set<string>()
  for (const artifact of artifacts.rows) {
    const producer = artifact.stage_instance_id?.split(":").pop()?.split("~")[0] ?? artifact.stage
    // A running run hands over only what finished; a stage still working is left out.
    if (running && !finished.has(producer) && stagePhase.has(producer.split("--")[0] ?? producer)) continue
    // A lane's producer is `<stage>--<lane>` (slice 32): it files under its stage's phase.
    const phase = stagePhase.get(producer) ?? stagePhase.get(producer.split("--")[0] ?? producer) ?? "unplaced"
    // An HTML work product (wireframes, user flows, mockups) keeps its kind, so it opens in a browser (slice 46).
    const extension = /^s*<(!doctype html|html)/i.test(artifact.body) ? "html" : "md"
    let path = `${phase}/${slug(producer)}/${slug(artifact.stage)}.${extension}`
    if (written.has(path)) path = `${phase}/${slug(producer)}/${slug(artifact.stage)}-v${artifact.version}.${extension}`
    written.add(path)
    record(path, artifact.body.endsWith("\n") ? artifact.body : `${artifact.body}\n`)
  }

  // Q&A: this run's answered questions, then any a restart carried from earlier runs.
  const questions = await pool().query<{ stage_instance_id: string; text: string; answer: string }>(
    "select stage_instance_id, text, answer from execution_questions where execution_id = $1 and answer is not null order by stage_instance_id, revision, round, question_id",
    [runId],
  )
  const carried = (events.rows.find((event) => event.type === "restart-prepared")?.payload.answers ?? []) as {
    stageId: string
    text: string
    answer: string
  }[]
  const qa = [
    ...carried.map((item) => ({ stageId: item.stageId, text: item.text, answer: item.answer })),
    ...questions.rows.map((row) => ({ stageId: row.stage_instance_id.slice(runId.length + 1), text: row.text, answer: row.answer })),
  ]
  record(
    "questions.md",
    [
      "# Questions and answers",
      "",
      ...(qa.length === 0
        ? ["No questions were answered in this intent."]
        : qa.map((item) => `## ${item.stageId}\n\n**Q**: ${item.text}\n\n**A**: ${item.answer}\n`)),
      "",
    ].join("\n"),
  )

  // The workflow audit trail, under upstream names, without bodies, prompts or answers.
  record(
    "audit.md",
    auditTrail(
      events.rows.map((event) => {
        const named = upstreamEvent(event.type, event.payload)
        return {
          at: event.at.toISOString(),
          name: named?.name ?? event.type,
          category: named?.category ?? "Platform",
          detail: redactedDetail(event.type, event.payload ?? {}),
        }
      }),
    ),
  )

  // The runtime graph and the pinned workflow projection.
  const graph = await graphOf(runId, stagePhase)
  record(
    "runtime-graph.json",
    `${JSON.stringify(
      {
        artifacts: graph.nodes.map((node) => ({
          key: node.key,
          title: node.title,
          type: node.type,
          producer: node.producer,
          phase: node.phaseId,
          version: node.version,
          sections: node.sections,
          items: node.items,
        })),
        links: graph.edges,
      },
      null,
      2,
    )}\n`,
  )
  const pinned = events.rows.find((event) => event.type === "workflow-pinned")?.payload
  const planned = events.rows.find((event) => event.type === "stages-planned")?.payload
  const row = executionRow.rows[0]
  const restart = events.rows.find((event) => event.type === "restarted-from")?.payload
  record(
    "workflow.json",
    `${JSON.stringify(
      {
        workflow: row ? { owner: row.workflow_owner, workflowId: row.workflow_id, version: Number(row.workflow_version) } : null,
        engineVersion: pinned?.engineVersion ?? null,
        scope: header.scopeId,
        stages: Array.isArray(planned?.stageIds) ? planned.stageIds : stages.map((stage) => stage.stageId),
        settings: row
          ? {
              cli: row.cli,
              model: row.model,
              parkReleaseSeconds: row.park_release_seconds,
              parallelism: row.parallelism,
              prStrategy: row.pr_strategy,
              automation: row.automation,
            }
          : null,
        restartOf: restart ? { runId: restart.of, fromStage: restart.fromStage } : null,
      },
      null,
      2,
    )}\n`,
  )
  record(
    "units.json",
    `${JSON.stringify(
      lanes.rows.map((lane) => ({ lane: lane.lane_id, unit: lane.unit_slug, status: lane.status, dependsOn: lane.depends_on })),
      null,
      2,
    )}\n`,
  )

  // Repositories and the intent branches of every run in the restart chain. URLs carry no credentials.
  // Every repository the space binds (slice 42); each is cloned into a folder named after it.
  const bindings = await (await spaceStore()).repositories(header.spaceId)
  const chain = await restartChainOf(runId)
  const runIds = chain.runs.length > 0 ? chain.runs.map((item) => item.runId) : [runId]
  const branches = await pool().query<{ execution_id: string; payload: Record<string, unknown> }>(
    "select execution_id, payload from execution_events where type = 'branch-opened' and execution_id = any($1::text[]) order by at",
    [runIds],
  )
  files.push({
    path: "repos.json",
    data: `${JSON.stringify(
      {
        repositories: bindings.map((binding) => ({ name: binding.name, url: safeRepositoryUrl(binding.url), baseBranch: binding.baseBranch })),
        branches: branches.rows.map((item) => ({
          run: item.execution_id,
          repository: item.payload.repository ?? null,
          base: item.payload.base ?? null,
          branch: item.payload.branch ?? null,
          current: item.execution_id === runId,
        })),
      },
      null,
      2,
    )}\n`,
  })

  // Harness config: the pinned workflow's agents and rules, where this CLI reads them.
  const store = catalog()
  // A run on a saved default version exports its forks over the SYSTEM blocks (ADR 0004).
  // A run on its tenant's saved version exports that tenant's forks over the SYSTEM blocks (ADR 0004, 0010).
  const owner = catalogOwnerSchema.safeParse(row?.workflow_owner).data ?? "SYSTEM"
  const heads = await store.resolveBlocks(owner)
  let agents = 0
  let rules = 0
  for (const head of heads) {
    if (head.type !== "agent" && head.type !== "rule") continue
    const body = await store.getBlock({ owner: head.owner, type: head.type, id: head.id, version: head.version })
    if (body === undefined) continue
    const dir = head.type === "agent" ? layout.agentsDir : layout.rulesDir
    files.push({ path: `${dir}/${slug(head.id)}.md`, data: body })
    if (head.type === "agent") agents++
    else rules++
  }
  files.push({
    path: layout.rootFile,
    data: [
      `# ${header.title}`,
      "",
      `Exported from cAIDLC run ${runId} on ${exportedAt} for ${layout.label} (${checkpoint}).`,
      "",
      "This is an AI-DLC workspace. Before you start:",
      "",
      `1. Read \`${RECORD_DIR}/aidlc-state.md\`. Its Continuation section names the stage to pick up.`,
      `2. Read the artifacts under \`${RECORD_DIR}/\` and the answered questions in \`${RECORD_DIR}/questions.md\`.`,
      `3. The agents are in \`${layout.agentsDir}/\` and the rules in \`${layout.rulesDir}/\`.`,
      "4. Clone each repository in `repos.json` into a folder named after it (one repository: into the workspace) and check out the current intent branch.",
      "",
      "This export is one-way: nothing you do here syncs back to cAIDLC. Source code, credentials, work in",
      "progress and raw agent logs are not included.",
      "",
    ].join("\n"),
  })

  const manifestFile = {
    path: "export-manifest.json",
    data: exportManifest(files, {
      runId,
      intent: header.title,
      harness,
      harnessLabel: layout.label,
      exportedAt,
      checkpoint,
      runStatus: header.rawStatus,
      workflow: row ? `${row.workflow_owner}/${row.workflow_id}@${row.workflow_version}` : SYSTEM_WORKFLOW_ID,
      counts: { artifacts: written.size, questions: qa.length, events: events.rows.length, agents, rules },
      excluded: ["source code", "credentials", "in-progress stage work", "raw agent logs"],
    }),
  }
  return {
    zip: zipStore([...files, manifestFile]),
    fileName: `aidlc-${slug(header.title).slice(0, 40)}-${harness}.zip`,
  }
}
