import Link from "next/link"
import { notFound, redirect } from "next/navigation"
import { cn } from "@workspace/ui/lib/utils"
import { Live } from "@/components/session/live"
import { NeedsApproval, StatusPill } from "@/components/shell/status"
import { requireViewer, roleOn } from "@/lib/auth"
import { gateLabel } from "@/lib/runs"
import {
  answeredQuestionsOf,
  artifactsOf,
  restartLinks,
  intentRunCount,
  changesOf,
  sessionHeader,
  phaseChecksOf,
  reviewsOf,
  stageDetail,
  stagesOf,
  streamOf,
  timelineOf,
  type StageRow,
} from "@/lib/session"
import { pool } from "@/lib/db"
import { MAX_QUESTION_ROUNDS, questionsFile, roleAllows } from "@caidlc/core"
import { GateCard } from "@/components/session/gate-card"
import { PhaseCheckCard } from "@/components/session/phase-check-card"
import { Prose } from "@/components/session/prose"
import { HtmlArtifact, isHtmlArtifact } from "@/components/session/html-artifact"
import { QuestionCard } from "@/components/session/question-card"
import { CancelRun } from "@/components/session/cancel-run"
import { DeleteIntent } from "@/components/session/delete-intent"
import { RestartForm } from "@/components/session/restart-form"
import { ExportMenu } from "@/components/session/export-menu"
import { DiscussionPanel } from "@/components/session/discussion-panel"
import { discussions, mentionables } from "@/lib/discussions"
import { ReviewCard } from "@/components/session/review-card"
import { openGate, WorkerUnavailable, type GateView } from "@/lib/worker"
import { phaseTone } from "@/lib/phase"
import { graphOf, observabilityOf, restartChainOf } from "@/lib/observe"
import { auditOf } from "@/lib/audit"
import { laneBoardOf } from "@/lib/lanes"
import { LaneBoard } from "@/components/session/lane-board"
import { AuditView } from "@/components/session/audit-view"
import { GraphView } from "@/components/session/graph-view"
import { ObservabilityView } from "@/components/session/observability-view"

export const dynamic = "force-dynamic"

type Search = Record<string, string | string[] | undefined>
const one = (value: string | string[] | undefined) =>
  Array.isArray(value) ? value[0] : value

/** One tab bar for the whole run (slice 19c): what each tab shows, in the order people use them. */
const tabs = [
  { id: "progress", label: "Progress" },
  { id: "lanes", label: "Lanes" },
  { id: "outputs", label: "Outputs" },
  { id: "changes", label: "Changes" },
  { id: "discussion", label: "Discussion" },
  { id: "graph", label: "Graph" },
  { id: "cost", label: "Cost & time" },
  { id: "audit", label: "Audit" },
] as const

type Tab = (typeof tabs)[number]["id"]

/** Links from before slice 19c: old panel and view names land on the tab that holds them now. */
function movedTab(
  tab: string | undefined,
  view: string | undefined
): Tab | undefined {
  if (view === "graph") return "graph"
  if (view === "observability") return "cost"
  const old: Record<string, Tab> = {
    products: "outputs",
    files: "changes",
    items: "graph",
    timeline: "cost",
  }
  return tab ? old[tab] : undefined
}

/** One word for each stage state, as the header line reads it. */
const stageWord: Record<string, string> = {
  PENDING: "Not started",
  RUNNING: "Running",
  AWAITING_APPROVAL: "Waiting for you",
  REVISING: "Revising",
  SUCCEEDED: "Done",
  SKIPPED: "Skipped",
  FAILED: "Failed",
}

/** A stage's state as a small icon: the rail and the stage header use the same one. */
function StageIcon({ status }: { status: string }) {
  const icon: Record<
    string,
    { mark: string; className: string; label: string }
  > = {
    SUCCEEDED: { mark: "✓", className: "text-phase-operation", label: "Done" },
    RUNNING: {
      mark: "●",
      className: "animate-pulse text-emerald-500",
      label: "Running",
    },
    AWAITING_APPROVAL: {
      mark: "◆",
      className: "text-gate",
      label: "Waiting for you",
    },
    REVISING: { mark: "↻", className: "text-brand", label: "Revising" },
    FAILED: { mark: "✕", className: "text-destructive", label: "Failed" },
    PENDING: {
      mark: "○",
      className: "text-muted-foreground/60",
      label: "Not started",
    },
  }
  const item = icon[status] ?? icon.PENDING!
  return (
    <span
      className={cn("w-3 shrink-0 text-center text-xs", item.className)}
      role="img"
      aria-label={item.label}
      title={item.label}
    >
      {item.mark}
    </span>
  )
}

/** The run's progress as one bar: a segment per phase, filled as its stages finish. */
function PhaseProgress({
  phases,
}: {
  phases: {
    phaseId: string
    label: string
    state: string
    done: number
    total: number
  }[]
}) {
  if (phases.length === 0) return null
  const current =
    phases.find((phase) => phase.state === "active") ??
    [...phases].reverse().find((phase) => phase.state === "done") ??
    phases[0]!
  const done = phases.reduce((sum, phase) => sum + phase.done, 0)
  const total = phases.reduce((sum, phase) => sum + phase.total, 0)
  return (
    <span
      className="flex min-w-48 items-center gap-2"
      aria-label={`${current.label}, ${done} of ${total} stages done`}
    >
      <span className="flex h-1.5 w-40 gap-0.5" aria-hidden>
        {phases.map((phase) => (
          <span
            key={phase.phaseId}
            className="h-full overflow-hidden rounded-full bg-muted"
            style={{ flexGrow: Math.max(phase.total, 1) }}
            title={`${phase.label}: ${phase.done} of ${phase.total}`}
          >
            <span
              className={cn("block h-full", phaseTone(phase.phaseId).bar)}
              style={{
                width: `${phase.total === 0 ? 0 : (phase.done / phase.total) * 100}%`,
              }}
            />
          </span>
        ))}
      </span>
      <span>
        <span className={cn("font-medium", phaseTone(current.phaseId).text)}>
          {current.label}
        </span>
        , {done} of {total} stages
      </span>
    </span>
  )
}

const stateTone: Record<string, string> = {
  PENDING: "text-muted-foreground",
  RUNNING: "text-sky-600",
  AWAITING_APPROVAL: "font-semibold text-gate-foreground dark:text-gate",
  REVISING: "text-gate-foreground dark:text-gate",
  SUCCEEDED: "text-emerald-600",
  SKIPPED: "text-muted-foreground/60 line-through",
  FAILED: "text-red-600",
}

/** The stage the stream follows: the selected one, else the one running or waiting, else the last that ran. */
function followedStage(
  stages: StageRow[],
  selected: string | undefined
): StageRow | undefined {
  if (selected) return stages.find((stage) => stage.key === selected) ?? stages.find((stage) => stage.stageId === selected)
  const live = stages.find((stage) =>
    ["RUNNING", "AWAITING_APPROVAL", "REVISING", "FAILED"].includes(
      stage.status
    )
  )
  return (
    live ??
    [...stages].reverse().find((stage) => stage.status === "SUCCEEDED") ??
    stages[0]
  )
}

export default async function SessionPage({
  params,
  searchParams,
}: {
  params: Promise<{ runId: string }>
  searchParams: Promise<Search>
}) {
  const { runId } = await params
  const search = await searchParams
  const person = await requireViewer()
  const header = await sessionHeader(runId)
  if (!header) notFound()
  // A non-member learns nothing about the run.
  const role = await roleOn(person, header.spaceId)
  const unread = role
    ? await (await discussions()).unread(runId, person.id).catch(() => 0)
    : 0
  if (!role) notFound()

  const selectedStage = one(search.stage)
  const moved = movedTab(one(search.tab), one(search.view))
  if (moved) {
    const query = new URLSearchParams(
      Object.entries(search).flatMap(([key, value]) =>
        key === "tab" || key === "view" || value === undefined
          ? []
          : [[key, one(value) ?? ""]]
      )
    )
    query.set("tab", moved)
    redirect(`/intents/${runId}?${query.toString()}`)
  }
  const tab: Tab =
    tabs.find((item) => item.id === one(search.tab))?.id ?? "progress"
  const { stages, phases } = await stagesOf(runId)
  // The lane board (slice 33): its tab shows only for a run whose construction ran in lanes.
  const laneBoard = await laneBoardOf(runId)
  const ran = stages.filter((stage) => stage.status !== "SKIPPED")
  const followed = followedStage(ran, selectedStage)
  const links = await restartLinks(runId)
  const intentRuns = await intentRunCount(runId)
  const answeredHere = followed ? await answeredQuestionsOf(runId, followed.stageInstanceId) : []
  // Restart from a stage (ADR 0008): the run must have reached it, not be mid-stage, and not be restarted already.
  const canRestart =
    !!followed &&
    !links.restartedAs &&
    header.rawStatus !== "RUNNING" &&
    followed.status !== "PENDING" &&
    followed.status !== "RUNNING" &&
    roleAllows(role, "answer")
  const followedAt = followed ? stages.findIndex((stage) => stage.stageId === followed.stageId) : -1
  const restartLater = followedAt >= 0 ? stages.slice(followedAt + 1).filter((stage) => stage.status !== "SKIPPED").map((stage) => stage.stageId) : []
  const waitingRun = header.rawStatus === "WAITING"
  const stagePhase = new Map(
    stages.map((stage) => [stage.stageId, stage.phaseId])
  )
  const [stream, detail, pendingGates] = await Promise.all([
    followed ? streamOf(runId, followed.stageInstanceId) : Promise.resolve([]),
    followed ? stageDetail(runId, followed.key) : Promise.resolve(null),
    pool()
      .query<{ gate_id: string }>(
        // A cancelled run (or one that was restarted) waits on no one, though its last gate row stays open.
        "select gate_id from execution_gates where execution_id = $1 and status = 'PENDING' and (select status from executions where id = $1) <> 'CANCELLED'",
        [runId]
      )
      .then((result) => result.rows.map((row) => row.gate_id)),
  ])
  const answered = await pool()
    .query<{ gate_id: string; answer: string; updated_at: Date }>(
      "select gate_id, answer, updated_at from execution_gates where execution_id = $1 and status = 'ANSWERED' order by updated_at",
      [runId]
    )
    .then((result) => result.rows)
  const reviews = followed
    ? (await reviewsOf(runId)).filter(
        (item) => item.stageInstanceId === followed.stageInstanceId
      )
    : []
  const latestReview = reviews.at(-1)
  const suggestedFeedback =
    latestReview && latestReview.verdict === "NOT-READY"
      ? latestReview.findings
          .map((finding) => `- ${finding.location}: ${finding.requiredAction}`)
          .join("\n")
      : null
  const phaseChecks = followed
    ? (await phaseChecksOf(runId)).filter(
        (item) => item.stageInstanceId === followed.stageInstanceId
      )
    : []
  const latestPhaseCheck = phaseChecks.at(-1)
  const phaseFeedback =
    latestPhaseCheck && latestPhaseCheck.verdict === "FAIL"
      ? latestPhaseCheck.findings
          .filter((finding) => finding.severity === "blocking")
          .map((finding) => `- ${finding.message}`)
          .join("\n")
      : null
  // Decisions people made on this stage (and its phase check), oldest first.
  const decisions = followed
    ? answered.filter(
        (row) =>
          gateLabel(row.gate_id).stageId === followed.stageId ||
          (row.gate_id.startsWith("phase:") &&
            gateLabel(row.gate_id).stageId === latestPhaseCheck?.phase)
      )
    : []
  // The stage's last result is its outcome; everything before it is the agent's activity, folded away.
  const outcome = [...stream]
    .reverse()
    .find((item) => item.kind === "result") as
    { kind: "result"; text: string; ok: boolean } | undefined
  const activity = stream.filter((item) => item.kind !== "result")
  const toolSteps = activity.filter((item) => item.kind === "tool").length
  // The open gate's choices come from the worker, which also checks every answer.
  let gate: GateView | undefined
  let gateUnavailable: string | null = null
  if (pendingGates.some((gateId) => !gateId.startsWith("learning:"))) {
    try {
      gate = await openGate(runId)
    } catch (error) {
      gateUnavailable =
        error instanceof WorkerUnavailable
          ? error.message
          : "The worker could not describe this gate."
    }
  }
  const link = (next: Record<string, string | undefined>) => {
    const query = new URLSearchParams()
    const merged = {
      tab: tab === "progress" ? undefined : tab,
      stage: selectedStage,
      ...next,
    }
    for (const [key, value] of Object.entries(merged))
      if (value) query.set(key, value)
    const text = query.toString()
    return text ? `/intents/${runId}?${text}` : `/intents/${runId}`
  }
  const realtimeUrl = process.env.NEXT_PUBLIC_CAIDLC_REALTIME_URL ?? null

  return (
    <main className="flex min-h-[calc(100svh-3rem)] flex-col">
      <header className="border-b px-5 pt-3 pb-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Link
            href="/work"
            className="text-sm text-muted-foreground hover:underline"
          >
            Work
          </Link>
          <h1
            className="min-w-0 flex-1 truncate text-lg leading-tight font-semibold"
            title={header.text}
          >
            {header.title}
          </h1>
          <span className="ml-auto flex items-center gap-3">
            {(pendingGates.length > 0 || header.status === "Failed") &&
            roleAllows(role, "answer") ? (
              <CancelRun runId={runId} />
            ) : null}
            <ExportMenu runId={runId} running={header.rawStatus === "RUNNING"} />
            {header.rawStatus !== "RUNNING" && roleAllows(role, "delete-intent") ? <DeleteIntent runId={runId} runs={intentRuns} /> : null}
            <Live runId={runId} realtimeUrl={realtimeUrl} />
          </span>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-muted-foreground">
          {pendingGates.length > 0 ? (
            <NeedsApproval />
          ) : (
            <StatusPill status={header.status} />
          )}
          {header.scopeId ? (
            <span className="rounded border px-1.5 py-0.5 text-foreground">
              {header.scopeId}
            </span>
          ) : null}
          {header.cli ? (
            <span>
              {header.cli}
              {header.model ? ` / ${header.model}` : ""}
            </span>
          ) : null}
          <PhaseProgress
            phases={phases.filter((phase) => phase.state !== "skipped")}
          />
        </div>
        {links.restartedAs ? (
          <p className="mt-2 rounded-md border border-brand/30 bg-brand/5 px-3 py-2 text-xs">
            This run was restarted from <span className="font-medium">{links.restartedAs.fromStage}</span>. Its results from
            that stage on are history.{" "}
            <Link href={`/intents/${links.restartedAs.runId}`} className="font-medium text-brand hover:underline">
              Open the restarted run
            </Link>
          </p>
        ) : null}
        {links.restartOf ? (
          <div className="mt-2 rounded-md border border-brand/30 bg-brand/5 px-3 py-2 text-xs">
            <p>
              Restarted from <span className="font-medium">{links.restartOf.fromStage}</span> of{" "}
              <Link href={`/intents/${links.restartOf.runId}`} className="font-medium text-brand hover:underline">
                the earlier run
              </Link>
              . Stages before it are carried over.
            </p>
            {links.restartOf.guidance ? (
              <p className="mt-1 whitespace-pre-wrap text-muted-foreground">Course correction: {links.restartOf.guidance}</p>
            ) : null}
          </div>
        ) : null}
        <nav
          aria-label="Run"
          className="mt-3 -mb-2 flex gap-1 overflow-x-auto text-sm"
        >
          {tabs.filter((item) => item.id !== "lanes" || laneBoard.lanes.length > 0).map((item) => (
            <Link
              key={item.id}
              href={link({
                tab: item.id === "progress" ? undefined : item.id,
                artifact: undefined,
                thread: undefined,
              })}
              aria-current={tab === item.id ? "page" : undefined}
              className={cn(
                "flex shrink-0 items-center gap-1.5 border-b-2 px-3 pt-1 pb-2",
                tab === item.id
                  ? "border-brand font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              )}
            >
              {item.label}
              {item.id === "discussion" && unread > 0 ? (
                <span
                  className="rounded-full bg-brand px-1.5 text-[10px] font-semibold text-white"
                  aria-label={`${unread} unread`}
                >
                  {unread}
                </span>
              ) : null}
            </Link>
          ))}
        </nav>
      </header>

      {gate || pendingGates.length > 0 ? (
        <div
          className="space-y-2 border-b bg-gate/5 px-5 py-4"
          aria-label="Needs you"
        >
          {gate?.kind === "question" ? (
            <QuestionCard
              runId={runId}
              stageId={gate.stageId}
              round={gate.round ?? 1}
              maxRounds={MAX_QUESTION_ROUNDS}
              questions={gate.questions ?? []}
              fileText={questionsFile(
                (gate.questions ?? []).map((question) => ({
                  ...question,
                  answer: null,
                }))
              )}
              canAnswer={roleAllows(role, "answer")}
            />
          ) : gate ? (
            <GateCard
              runId={runId}
              kind={gate.kind}
              stageId={gate.stageId}
              revision={gate.revision}
              maxRevisions={gate.maxRevisions}
              options={gate.options}
              laterStages={gate.laterStages}
              reshapeStages={
                gate.kind === "plan-approval"
                  ? stages
                      .filter(
                        (stage) =>
                          stage.status === "PENDING" &&
                          !links.carried.includes(stage.stageId) &&
                          stage.stageId !== links.restartOf?.fromStage
                      )
                      .map((stage) => stage.stageId)
                  : undefined
              }
              error={gate.error}
              canAnswer={roleAllows(role, "answer")}
              suggestedFeedback={
                gate.stageId !== followed?.stageId
                  ? null
                  : gate.kind === "phase-boundary"
                    ? phaseFeedback
                    : suggestedFeedback
              }
            />
          ) : null}
          {gate && gate.stageId && gate.stageId !== followed?.stageId ? (
            <Link
              href={link({ tab: undefined, stage: gate.stageId })}
              className="inline-block text-xs font-medium text-brand hover:underline"
            >
              Open {gate.stageId} to see what it produced
            </Link>
          ) : null}
          {pendingGates
            .filter((gateId) => !gate || gateId.startsWith("learning:"))
            .map((gateId) => (
              <div
                key={gateId}
                className="rounded border border-l-4 border-gate/50 border-l-gate bg-gate/10 p-3"
              >
                <div className="flex items-center gap-2">
                  <NeedsApproval />
                  <span className="font-medium">{gateLabel(gateId).kind}</span>
                  {gateLabel(gateId).stageId ? (
                    <span className="text-muted-foreground">
                      {gateLabel(gateId).stageId}
                    </span>
                  ) : null}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {gateId.startsWith("learning:") ? (
                    <>
                      Answer learning questions from the worker for now:{" "}
                      <code>learn {runId} …</code>.
                    </>
                  ) : (
                    <>
                      {gateUnavailable ?? "This gate cannot be answered here."}{" "}
                      You can still answer from the worker:{" "}
                      <code>answer {runId} &quot;…&quot;</code>.
                    </>
                  )}
                </p>
              </div>
            ))}
        </div>
      ) : null}

      {tab === "lanes" ? (
        <LaneBoard runId={runId} board={laneBoard} canRepair={roleAllows(role, "answer")} />
      ) : tab === "graph" ? (
        <div className="flex min-h-[75svh] flex-col">
          <GraphView
            {...await graphOf(runId, stagePhase)}
            selected={one(search.artifact)}
            href={(next) => link({ tab: "graph", ...next })}
          />
        </div>
      ) : tab === "cost" ? (
        <div>
          <ObservabilityView
            data={await observabilityOf(runId)}
            stagePhase={stagePhase}
            chain={await restartChainOf(runId)}
          />
          <section aria-label="Timeline" className="border-t p-5 text-sm">
            <h2 className="mb-2 font-semibold">Timeline</h2>
            <Workspace
              tab="timeline"
              runId={runId}
              stagePhase={stagePhase}
              selectedArtifact={undefined}
              link={link}
            />
          </section>
        </div>
      ) : tab === "audit" ? (
        <AuditView
          data={await auditOf(runId, stagePhase)}
          category={one(search.cat)}
          categoryLink={(category) => link({ tab: "audit", cat: category })}
        />
      ) : tab === "discussion" ? (
        <div className="w-full p-5 text-sm">
          <DiscussionPanel
            runId={runId}
            viewer={person.id}
            canPost={roleAllows(role, "post")}
            canRedact={roleAllows(role, "redact")}
            members={await mentionables(header.spaceId)}
            artifacts={(await artifactsOf(runId, stagePhase))
              .filter((artifact) => !artifact.superseded)
              .map((artifact) => ({
                key: artifact.key,
                title: artifact.title,
              }))}
            stages={ran.map((stage) => stage.stageId)}
            search={{
              thread: one(search.thread),
              status: one(search.status),
              q: one(search.q),
              anchor: one(search.anchor),
            }}
            link={link}
          />
        </div>
      ) : tab === "outputs" || tab === "changes" ? (
        <div className="w-full p-5 text-sm">
          <Workspace
            tab={tab === "outputs" ? "products" : "changes"}
            runId={runId}
            stagePhase={stagePhase}
            selectedArtifact={one(search.artifact)}
            artifactAs={one(search.as)}
            link={link}
          />
        </div>
      ) : (
        <div className="grid flex-1 grid-cols-[13rem_minmax(0,1fr)]">
          <aside
            className="sticky top-0 max-h-svh self-start overflow-y-auto border-r p-2 text-sm"
            aria-label="Stages"
          >
            <Link
              href={link({ stage: undefined })}
              className={cn(
                "mb-2 flex items-center gap-2 rounded px-2 py-1 text-xs",
                !selectedStage
                  ? "bg-muted font-medium"
                  : "text-muted-foreground hover:bg-muted"
              )}
              title="Show whichever stage is running"
            >
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  header.status === "Running"
                    ? "animate-pulse bg-emerald-500"
                    : "bg-muted-foreground/40"
                )}
                aria-hidden
              />
              Follow the run
            </Link>
            <div className="space-y-3">
              {phases
                .filter((phase) => phase.state !== "skipped")
                .map((phase) => {
                  const tone = phaseTone(phase.phaseId)
                  const inPhase = ran.filter(
                    (stage) => stagePhase.get(stage.stageId) === phase.phaseId
                  )
                  if (inPhase.length === 0) return null
                  return (
                    <section key={phase.phaseId} aria-label={phase.label}>
                      <h3
                        className={cn(
                          "flex items-center gap-1.5 px-2 pb-1 text-xs font-semibold",
                          tone.text
                        )}
                      >
                        <span
                          className={cn("size-2 rounded-full", tone.dot)}
                          aria-hidden
                        />
                        {phase.label}
                        <span className="ml-auto font-normal text-muted-foreground">
                          {phase.done}/{phase.total}
                        </span>
                      </h3>
                      <ol
                        className={cn(
                          "ml-2.5 space-y-0.5 border-l-2 pl-1",
                          tone.rule
                        )}
                      >
                        {inPhase.map((stage) => (
                          <li key={stage.stageInstanceId}>
                            <Link
                              href={link({ stage: stage.key })}
                              className={cn(
                                "flex items-center gap-2 rounded px-2 py-1 hover:bg-muted",
                                followed?.key === stage.key &&
                                  "bg-muted font-medium",
                                stage.status === "AWAITING_APPROVAL" &&
                                  "bg-gate/15"
                              )}
                            >
                              <StageIcon status={stage.status} />
                              <span className="truncate">{stage.stageId}</span>
                              {stage.unit ? (
                                <span className="truncate rounded bg-muted px-1 text-[10px] text-muted-foreground">{stage.unit}</span>
                              ) : null}                            </Link>
                          </li>
                        ))}
                      </ol>
                    </section>
                  )
                })}
            </div>
            {stages.some((stage) => stage.status === "SKIPPED" && !stage.reshaped) ? (
              <p className="mt-3 px-2 text-xs text-muted-foreground">
                {stages.filter((stage) => stage.status === "SKIPPED" && !stage.reshaped).length}{" "}
                stages are not part of this scope
              </p>
            ) : null}
            {stages.some((stage) => stage.reshaped) ? (
              <p className="mt-1 px-2 text-xs text-muted-foreground">
                Turned off at plan approval:{" "}
                {stages
                  .filter((stage) => stage.reshaped)
                  .map((stage) => stage.stageId)
                  .join(", ")}
              </p>
            ) : null}
          </aside>

          <section className="min-w-0" aria-label="Stage">
            <div className="w-full p-5 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                {followed ? <StageIcon status={followed.status} /> : null}
                <h2 className="text-base font-semibold">
                  {followed?.stageId ?? "No stage has started yet"}
                  {followed?.unit ? <span className="ml-2 font-normal text-muted-foreground">for {followed.unit}</span> : null}
                </h2>
                {followed ? (
                  <span className="text-xs text-muted-foreground">
                    {stageWord[followed.status] ?? followed.status}
                  </span>
                ) : null}
                {detail?.usage ? (
                  <span className="ml-auto flex gap-3 text-xs text-muted-foreground">
                    {detail.durationMs !== null ? (
                      <span>{(detail.durationMs / 1000).toFixed(0)}s</span>
                    ) : null}
                    {detail.usage.costUsd !== null ? (
                      <span>${detail.usage.costUsd.toFixed(4)}</span>
                    ) : null}
                    <span title="Input and output tokens">
                      {detail.usage.inputTokens.toLocaleString()} in,{" "}
                      {detail.usage.outputTokens.toLocaleString()} out
                    </span>
                  </span>
                ) : null}
              </div>

              <div className="mt-3 space-y-3">
                {outcome ? (
                  <div
                    className={cn(
                      "rounded-md border-l-4 p-3",
                      outcome.ok
                        ? "border-l-phase-operation bg-phase-operation/5"
                        : "border-l-destructive bg-destructive/5"
                    )}
                  >
                    <Prose text={outcome.text} />
                  </div>
                ) : followed && followed.status === "RUNNING" ? (
                  <p className="text-muted-foreground">
                    Working on it. The agent&apos;s steps appear below as it
                    goes.
                  </p>
                ) : followed ? (
                  <p className="text-muted-foreground">
                    This stage has not reported a result.
                  </p>
                ) : null}
                {latestReview ? (
                  <ReviewCard
                    review={latestReview}
                    earlier={reviews.length - 1}
                  />
                ) : null}
                {latestPhaseCheck ? (
                  <PhaseCheckCard
                    check={latestPhaseCheck}
                    earlier={phaseChecks.length - 1}
                  />
                ) : null}
                {detail ? <StageFacts detail={detail} /> : null}
                {followed && decisions.length > 0 ? (
                  <section aria-label="Decisions" className="space-y-1.5">
                    <h3 className="text-xs font-semibold text-muted-foreground">
                      Decisions
                    </h3>
                    {decisions.map((row) => (
                      <div
                        key={row.gate_id}
                        className="rounded border-l-4 border-l-muted-foreground/30 bg-muted/30 px-3 py-2 text-xs"
                      >
                        <span className="font-medium">
                          {gateLabel(row.gate_id).kind}
                        </span>
                        {gateLabel(row.gate_id).revision > 0 ? (
                          <span className="text-muted-foreground">
                            {" "}
                            on revision {gateLabel(row.gate_id).revision}
                          </span>
                        ) : null}
                        <span className="ml-2 text-muted-foreground">
                          {row.updated_at.toISOString().slice(11, 16)}
                        </span>
                        <p
                          className={cn(
                            "mt-1 whitespace-pre-wrap",
                            row.answer.startsWith("Changes requested") &&
                              "text-gate-foreground dark:text-gate"
                          )}
                        >
                          {row.answer}
                        </p>
                      </div>
                    ))}
                  </section>
                ) : null}
                {followed && answeredHere.length > 0 ? (
                  <section aria-label="Questions answered" className="space-y-1.5">
                    <h3 className="text-xs font-semibold text-muted-foreground">Questions answered</h3>
                    {answeredHere.map((question) => (
                      <div key={question.text} className="space-y-1.5 rounded border-l-4 border-l-muted-foreground/30 bg-muted/30 px-3 py-2 text-xs">
                        <p className="font-medium">{question.text}</p>
                        <p className="whitespace-pre-wrap">{question.answer}</p>
                        {canRestart ? (
                          <RestartForm
                            runId={runId}
                            fromStage={followed.stageId}
                            laterStages={restartLater}
                            waiting={waitingRun}
                            revise={{ text: question.text, answer: question.answer }}
                          />
                        ) : null}
                      </div>
                    ))}
                  </section>
                ) : null}
                {canRestart && followed ? (
                  <RestartForm runId={runId} fromStage={followed.stageId} laterStages={restartLater} waiting={waitingRun} />
                ) : null}
                {activity.length > 0 ? (
                  <details
                    className="group rounded-md border"
                    open={followed?.status === "RUNNING"}
                  >
                    <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs font-medium text-muted-foreground hover:text-foreground">
                      <span
                        className="transition-transform group-open:rotate-90"
                        aria-hidden
                      >
                        ›
                      </span>
                      Agent activity
                      <span className="font-normal">
                        {toolSteps} tool {toolSteps === 1 ? "call" : "calls"},{" "}
                        {activity.length - toolSteps} notes
                      </span>
                    </summary>
                    <ol className="space-y-2 border-t p-3">
                      {activity.map((item, index) => (
                        <li key={index}>
                          {item.kind === "text" ? (
                            <p className="whitespace-pre-wrap">{item.text}</p>
                          ) : null}
                          {item.kind === "tool" ? (
                            <div className="flex min-w-0 items-baseline gap-2 rounded border bg-muted/40 px-2 py-1 font-mono text-xs">
                              <span className="shrink-0 font-semibold">
                                › {item.name}
                              </span>
                              <span className="min-w-0 truncate text-muted-foreground">
                                {item.summary.replace(/\s+/g, " ").trim()}
                              </span>
                            </div>
                          ) : null}
                          {item.kind === "raw" ? (
                            <pre className="font-mono text-xs whitespace-pre-wrap text-muted-foreground">
                              {item.text}
                            </pre>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </details>
                ) : null}
              </div>
            </div>
          </section>
        </div>
      )}
    </main>
  )
}

function StageFacts({
  detail,
}: {
  detail: NonNullable<Awaited<ReturnType<typeof stageDetail>>>
}) {
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-1 border-t px-4 py-2 text-xs text-muted-foreground">
      <span>Attempt {detail.attempt ?? "-"}</span>
      {detail.sensors.map((sensor) => (
        <span key={sensor.sensorId}>
          {sensor.sensorId}{" "}
          <span
            className={cn(
              "font-medium",
              sensor.verdict === "passed"
                ? "text-emerald-600"
                : sensor.verdict === "failed"
                  ? "text-red-600"
                  : "text-amber-600"
            )}
          >
            {sensor.verdict === "passed"
              ? "PASS"
              : sensor.verdict === "failed"
                ? "FAIL"
                : "INCONCLUSIVE"}
          </span>{" "}
          ({sensor.severity})
        </span>
      ))}
      {detail.commit ? (
        <span>
          commit{" "}
          {detail.commit.commit ? detail.commit.commit.slice(0, 8) : "none"}
          {detail.commit.changes.length > 0
            ? ` · ${detail.commit.changes.length} file(s)`
            : ""}
        </span>
      ) : null}
      {detail.gates.map((gate) => (
        <span key={gate.gateId}>
          {gate.kind}:{" "}
          {gate.status === "ANSWERED"
            ? `answered "${gate.answer ?? ""}"`
            : "open"}
        </span>
      ))}
    </div>
  )
}

async function Workspace({
  tab,
  runId,
  stagePhase,
  selectedArtifact,
  artifactAs,
  link,
}: {
  /** A panel, or "timeline" when Observability shows it. */
  tab: string
  runId: string
  stagePhase: Map<string, string>
  selectedArtifact: string | undefined
  /** An HTML work product's view (slice 46): "source", else rendered. */
  artifactAs?: string | undefined
  link: (next: Record<string, string | undefined>) => string
}) {
  if (tab === "products") {
    const artifacts = await artifactsOf(runId, stagePhase)
    const open = artifacts.find((artifact) => artifact.id === selectedArtifact)
    if (open) {
      return (
        <article className="space-y-2">
          <Link
            href={link({ artifact: undefined })}
            className="text-xs text-muted-foreground hover:underline"
          >
            ← Work products
          </Link>
          <h2 className="font-medium">{open.title}</h2>
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              {open.type ?? "stage summary"} · by{" "}
              {open.producer ?? "unknown stage"} · v{open.version}
            </span>
            <Link
              href={link({
                tab: "discussion",
                artifact: undefined,
                anchor: `artifact:${open.key}`,
              })}
              className="ml-auto font-medium text-brand hover:underline"
            >
              Discuss
            </Link>
          </p>
          {isHtmlArtifact(open.type, open.body) ? (
            <HtmlArtifact
              body={open.body}
              title={open.title}
              source={artifactAs === "source"}
              renderedHref={link({ artifact: open.id })}
              sourceHref={link({ artifact: open.id, as: "source" })}
            />
          ) : (
            <div className="rounded bg-muted/40 p-3 text-sm">
              <Prose text={open.body} />
            </div>
          )}
        </article>
      )
    }
    // The default phases, then any a workflow added (slice 50), so no work product is left out.
    const defaults = ["initialization", "ideation", "inception", "construction", "operation"]
    const phases = [
      ...defaults,
      ...new Set(
        artifacts
          .map((artifact) => artifact.phaseId)
          .filter((phase): phase is string => !!phase && !defaults.includes(phase))
      ),
    ]
    return (
      <div className="space-y-4">
        {artifacts.length === 0 ? (
          <p className="text-muted-foreground">No work products yet.</p>
        ) : null}
        {phases.map((phase) => {
          const inPhase = artifacts.filter(
            (artifact) => (artifact.phaseId ?? "initialization") === phase
          )
          if (inPhase.length === 0) return null
          return (
            <section key={phase}>
              <h3
                className={cn(
                  "mb-1 flex items-center gap-1.5 text-xs font-semibold capitalize",
                  phaseTone(phase).text
                )}
              >
                <span
                  className={cn("size-2 rounded-full", phaseTone(phase).dot)}
                  aria-hidden
                />
                {phase}
              </h3>
              <ul className="space-y-1">
                {inPhase.map((artifact) => (
                  <li
                    key={artifact.id}
                    className={cn(artifact.superseded && "opacity-50")}
                  >
                    <Link
                      href={link({ artifact: artifact.id })}
                      className={cn(
                        "block rounded border border-l-4 p-2 hover:bg-muted",
                        phaseTone(phase).rule
                      )}
                    >
                      <div className="truncate font-medium">
                        {artifact.title}
                      </div>
                      <div className="text-xs text-muted-foreground">
                        {artifact.type ?? "stage summary"} · by{" "}
                        {artifact.producer ?? "?"}
                        {isHtmlArtifact(artifact.type, artifact.body) ? " · HTML" : ""}
                        {artifact.superseded ? " · superseded" : ""}
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          )
        })}
      </div>
    )
  }
  if (tab === "changes") {
    const all = await changesOf(runId)
    if (!all)
      return (
        <p className="text-muted-foreground">
          This run has no bound repository, so there is no branch to show.
        </p>
      )
    // Each repository's branch (slice 42): files changed, then the diff, one panel per repository.
    return (
      <div className="space-y-8">
        {all.map((changes) => (
          <section key={changes.repository ?? "repository"} className="space-y-2">
            {all.length > 1 ? <h3 className="text-sm font-semibold">{changes.repository}</h3> : null}
            <div key={changes.repository ?? "repository"} className="space-y-3">
              <div className="space-y-2">
                <p className="text-xs text-muted-foreground">
                  <code>{changes.branch}</code> against <code>{changes.base}</code>
                </p>
                {changes.pullRequests.length > 0 ? (
                  <ul className="space-y-1 text-xs">
                    {changes.pullRequests.map((request) => (
                      <li key={request.id}>
                        <a href={request.url} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                          Pull request{request.number ? ` #${request.number}` : ""}
                        </a>{" "}
                        <span className="text-muted-foreground">from <code>{request.head}</code></span>
                      </li>
                    ))}
                  </ul>
                ) : null}
                {changes.compareUrl ? (
                  <p className="text-xs">
                    The branch lives on the repository host.{" "}
                    <a href={changes.compareUrl} target="_blank" rel="noreferrer" className="font-medium text-brand hover:underline">
                      See its changes there
                    </a>
                    .
                  </p>
                ) : null}
                {changes.files.length === 0 && !changes.compareUrl ? (
                  <p className="text-muted-foreground">No files changed yet.</p>
                ) : null}
                <ul className="space-y-0.5 font-mono text-xs">
                  {changes.files.map((line) => (
                    <li key={line}>{line.replace("\t", "  ")}</li>
                  ))}
                </ul>
              </div>
              {changes.diff ? (
                <pre className="overflow-x-auto font-mono text-xs leading-relaxed">
                  {changes.diff.split("\n").map((line, index) => (
                    <div
                      key={index}
                      className={cn(
                        line.startsWith("+") &&
                          !line.startsWith("+++") &&
                          "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
                        line.startsWith("-") &&
                          !line.startsWith("---") &&
                          "bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-200",
                        line.startsWith("@@") && "text-sky-700"
                      )}
                    >
                      {line || " "}
                    </div>
                  ))}
                </pre>
              ) : (
                <p className="text-muted-foreground">No changes yet.</p>
              )}
            </div>
          </section>
        ))}
      </div>
    )
  }
  const timeline = await timelineOf(runId)
  return (
    <ol className="space-y-1 text-xs">
      {timeline.map((entry) => (
        <li key={entry.seq} className="flex gap-2">
          <span className="text-muted-foreground tabular-nums">
            {entry.at.slice(11, 19)}
          </span>
          <span
            className={cn(
              "font-mono",
              entry.upstream ? "" : "text-muted-foreground"
            )}
          >
            {entry.upstream ?? entry.type}
          </span>
          <span className="truncate text-muted-foreground">{entry.detail}</span>
        </li>
      ))}
    </ol>
  )
}
