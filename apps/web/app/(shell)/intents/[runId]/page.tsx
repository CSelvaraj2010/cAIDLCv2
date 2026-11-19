import Link from "next/link"
import { notFound } from "next/navigation"
import { cn } from "@workspace/ui/lib/utils"
import { Live } from "@/components/session/live"
import { NeedsApproval, StatusPill } from "@/components/shell/status"
import { requireViewer, roleOn } from "@/lib/auth"
import { gateLabel } from "@/lib/runs"
import {
  artifactsOf,
  changesOf,
  itemsOf,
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
import { QuestionCard } from "@/components/session/question-card"
import { CancelRun } from "@/components/session/cancel-run"
import { DiscussionPanel } from "@/components/session/discussion-panel"
import { discussions, mentionables } from "@/lib/discussions"
import { ReviewCard } from "@/components/session/review-card"
import { openGate, WorkerUnavailable, type GateView } from "@/lib/worker"
import { phaseTone } from "@/lib/phase"
import { graphOf, observabilityOf } from "@/lib/observe"
import { GraphView } from "@/components/session/graph-view"
import { ObservabilityView } from "@/components/session/observability-view"

export const dynamic = "force-dynamic"

type Search = Record<string, string | string[] | undefined>
const one = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value)

const tabs = [
  { id: "products", label: "Work products" },
  { id: "items", label: "Items" },
  { id: "files", label: "Files" },
  { id: "changes", label: "Changes" },
  { id: "timeline", label: "Timeline" },
  { id: "discussion", label: "Discussion" },
] as const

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
function followedStage(stages: StageRow[], selected: string | undefined): StageRow | undefined {
  if (selected) return stages.find((stage) => stage.stageId === selected)
  const live = stages.find((stage) => ["RUNNING", "AWAITING_APPROVAL", "REVISING", "FAILED"].includes(stage.status))
  return live ?? [...stages].reverse().find((stage) => stage.status === "SUCCEEDED") ?? stages[0]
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
  const unread = role ? await (await discussions()).unread(runId, person.id).catch(() => 0) : 0
  if (!role) notFound()

  const selectedStage = one(search.stage)
  const tab = tabs.find((item) => item.id === one(search.tab))?.id ?? "products"
  const view = (["graph", "observability"] as const).find((item) => item === one(search.view)) ?? "session"
  const { stages, phases } = await stagesOf(runId)
  const ran = stages.filter((stage) => stage.status !== "SKIPPED")
  const followed = followedStage(ran, selectedStage)
  const stagePhase = new Map(stages.map((stage) => [stage.stageId, stage.phaseId]))
  const [stream, detail, pendingGates] = await Promise.all([
    followed ? streamOf(runId, followed.stageInstanceId) : Promise.resolve([]),
    followed ? stageDetail(runId, followed.stageId) : Promise.resolve(null),
    pool()
      .query<{ gate_id: string }>("select gate_id from execution_gates where execution_id = $1 and status = 'PENDING'", [runId])
      .then((result) => result.rows.map((row) => row.gate_id)),
  ])
  const answered = await pool()
    .query<{ gate_id: string; answer: string; updated_at: Date }>(
      "select gate_id, answer, updated_at from execution_gates where execution_id = $1 and status = 'ANSWERED' order by updated_at",
      [runId],
    )
    .then((result) => result.rows)
  const reviews = followed ? (await reviewsOf(runId)).filter((item) => item.stageInstanceId === followed.stageInstanceId) : []
  const latestReview = reviews.at(-1)
  const suggestedFeedback =
    latestReview && latestReview.verdict === "NOT-READY"
      ? latestReview.findings.map((finding) => `- ${finding.location}: ${finding.requiredAction}`).join("\n")
      : null
  const phaseChecks = followed ? (await phaseChecksOf(runId)).filter((item) => item.stageInstanceId === followed.stageInstanceId) : []
  const latestPhaseCheck = phaseChecks.at(-1)
  const phaseFeedback =
    latestPhaseCheck && latestPhaseCheck.verdict === "FAIL"
      ? latestPhaseCheck.findings
          .filter((finding) => finding.severity === "blocking")
          .map((finding) => `- ${finding.message}`)
          .join("\n")
      : null
  // The open gate's choices come from the worker, which also checks every answer.
  let gate: GateView | undefined
  let gateUnavailable: string | null = null
  if (pendingGates.some((gateId) => !gateId.startsWith("learning:"))) {
    try {
      gate = await openGate(runId)
    } catch (error) {
      gateUnavailable = error instanceof WorkerUnavailable ? error.message : "The worker could not describe this gate."
    }
  }
  const link = (next: Record<string, string | undefined>) => {
    const query = new URLSearchParams()
    const merged = { view: view === "session" ? undefined : view, stage: selectedStage, tab: tab === "products" ? undefined : tab, ...next }
    for (const [key, value] of Object.entries(merged)) if (value) query.set(key, value)
    const text = query.toString()
    return text ? `/intents/${runId}?${text}` : `/intents/${runId}`
  }
  const realtimeUrl = process.env.NEXT_PUBLIC_CAIDLC_REALTIME_URL ?? null

  return (
    <main className="flex h-[calc(100svh-3rem)] flex-col">
      <header className="space-y-2 border-b px-5 py-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Link href="/work" className="text-muted-foreground hover:underline">
            Work
          </Link>
          <span className="text-muted-foreground">/</span>
          <h1 className="max-w-3xl truncate font-semibold" title={header.text}>
            {header.title}
          </h1>
          {header.scopeId ? <span className="rounded border px-1.5 text-xs">{header.scopeId}</span> : null}
          {header.cli ? (
            <span className="text-xs text-muted-foreground">
              {header.cli}
              {header.model ? ` / ${header.model}` : ""}
            </span>
          ) : null}
          {pendingGates.length > 0 ? <NeedsApproval /> : <StatusPill status={header.status} />}
          <span className="ml-auto flex items-center gap-3">
            {(pendingGates.length > 0 || header.status === "Failed") && roleAllows(role, "answer") ? <CancelRun runId={runId} /> : null}
            <Live runId={runId} realtimeUrl={realtimeUrl} />
          </span>
        </div>
        <nav aria-label="Phases" className="flex flex-wrap items-center gap-1 text-xs">
          {phases
            .filter((phase) => phase.state !== "skipped")
            .map((phase, index) => (
              <span key={phase.phaseId} className="flex items-center gap-1">
                {index > 0 ? <span className="text-muted-foreground">›</span> : null}
                <span
                  className={cn(
                    "inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5",
                    phase.state === "pending" ? "border-dashed text-muted-foreground" : phaseTone(phase.phaseId).soft,
                    phase.state === "active" && "font-semibold ring-2 ring-current/25",
                  )}
                  aria-current={phase.state === "active" ? "step" : undefined}
                >
                  <span
                    className={cn("size-1.5 rounded-full", phase.state === "pending" ? "bg-muted-foreground/40" : phaseTone(phase.phaseId).dot)}
                    aria-hidden
                  />
                  {phase.state === "done" ? "✓ " : ""}
                  {phase.label} {phase.done}/{phase.total}
                </span>
              </span>
            ))}
          <span className="ml-auto flex gap-1">
            {(
              [
                { id: "session", label: "Session" },
                { id: "graph", label: "Graph" },
                { id: "observability", label: "Observability" },
              ] as const
            ).map((item) => (
              <Link
                key={item.id}
                href={link({ view: item.id === "session" ? undefined : item.id, artifact: undefined })}
                aria-current={view === item.id ? "page" : undefined}
                className={cn("rounded px-2 py-0.5", view === item.id ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted")}
              >
                {item.label}
              </Link>
            ))}
            <span className="rounded px-2 py-0.5 text-muted-foreground/50" title="Arrives with slice 22">
              Audit
            </span>
          </span>
        </nav>
      </header>

      {view === "graph" ? (
        <GraphView {...await graphOf(runId, stagePhase)} selected={one(search.artifact)} href={(next) => link({ view: "graph", ...next })} />
      ) : view === "observability" ? (
        <ObservabilityView data={await observabilityOf(runId)} stagePhase={stagePhase} />
      ) : (
      <div className="grid min-h-0 flex-1 grid-cols-[14rem_minmax(0,1fr)_minmax(0,26rem)]">
        <aside className="overflow-y-auto border-r p-2 text-sm" aria-label="Stages">
          <Link
            href={link({ stage: undefined })}
            className={cn("mb-2 block rounded px-2 py-1 text-xs", !selectedStage ? "bg-muted font-medium" : "text-muted-foreground")}
          >
            ● Follow run
          </Link>
          <div className="space-y-3">
            {phases
              .filter((phase) => phase.state !== "skipped")
              .map((phase) => {
                const tone = phaseTone(phase.phaseId)
                const inPhase = ran.filter((stage) => stagePhase.get(stage.stageId) === phase.phaseId)
                if (inPhase.length === 0) return null
                return (
                  <section key={phase.phaseId} aria-label={phase.label}>
                    <h3 className={cn("flex items-center gap-1.5 px-2 pb-1 text-[11px] font-semibold uppercase tracking-wide", tone.text)}>
                      <span className={cn("size-2 rounded-full", tone.dot)} aria-hidden />
                      {phase.label}
                    </h3>
                    <ol className={cn("ml-2.5 space-y-0.5 border-l-2 pl-1", tone.rule)}>
                      {inPhase.map((stage) => (
                        <li key={stage.stageInstanceId}>
                          <Link
                            href={link({ stage: stage.stageId })}
                            className={cn(
                              "flex items-center gap-2 rounded px-2 py-1 hover:bg-muted",
                              followed?.stageId === stage.stageId && "bg-muted font-medium",
                              stage.status === "AWAITING_APPROVAL" && "bg-gate/15",
                            )}
                          >
                            <code className={cn("text-xs", stateTone[stage.status])}>{stage.checkbox}</code>
                            <span className="truncate">{stage.stageId}</span>
                          </Link>
                        </li>
                      ))}
                    </ol>
                  </section>
                )
              })}
          </div>
          <p className="mt-3 px-2 text-xs text-muted-foreground">
            {stages.filter((stage) => stage.status === "SKIPPED").length} placements skipped by this scope
          </p>
        </aside>

        <section className="flex min-h-0 flex-col" aria-label="Run">
          <div className="flex items-center gap-2 border-b px-4 py-2 text-sm">
            <span className="font-medium">{followed?.stageId ?? "No stage yet"}</span>
            {followed ? <code className={cn("text-xs", stateTone[followed.status])}>{followed.checkbox}</code> : null}
            {detail?.usage ? (
              <span className="ml-auto text-xs text-muted-foreground">
                {detail.usage.inputTokens.toLocaleString()} in · {detail.usage.outputTokens.toLocaleString()} out
                {detail.usage.costUsd !== null ? ` · $${detail.usage.costUsd.toFixed(4)}` : ""}
                {detail.durationMs !== null ? ` · ${(detail.durationMs / 1000).toFixed(0)}s` : ""}
              </span>
            ) : null}
          </div>
          <ol className="flex-1 space-y-2 overflow-y-auto p-4 text-sm">
            {stream.length === 0 ? <li className="text-muted-foreground">No output recorded for this stage.</li> : null}
            {stream.map((item, index) => (
              <li key={index}>
                {item.kind === "text" ? <p className="whitespace-pre-wrap">{item.text}</p> : null}
                {item.kind === "tool" ? (
                  <div className="flex min-w-0 items-baseline gap-2 rounded border bg-muted/40 px-2 py-1 font-mono text-xs">
                    <span className="shrink-0 font-semibold">› {item.name}</span>
                    <span className="min-w-0 truncate text-muted-foreground">{item.summary.replace(/\s+/g, " ").trim()}</span>
                  </div>
                ) : null}
                {item.kind === "result" ? (
                  <div className={cn("rounded border-l-4 p-3", item.ok ? "border-emerald-400 bg-emerald-50/50 dark:bg-emerald-950/30" : "border-red-400 bg-red-50/50")}>
                    <div className="mb-1 text-xs font-medium text-muted-foreground">Result</div>
                    <p className="whitespace-pre-wrap">{item.text}</p>
                  </div>
                ) : null}
                {item.kind === "raw" ? <pre className="whitespace-pre-wrap font-mono text-xs text-muted-foreground">{item.text}</pre> : null}
              </li>
            ))}
            {latestReview ? (
              <li key="review">
                <ReviewCard review={latestReview} earlier={reviews.length - 1} />
              </li>
            ) : null}
            {latestPhaseCheck ? (
              <li key="phase-check">
                <PhaseCheckCard check={latestPhaseCheck} earlier={phaseChecks.length - 1} />
              </li>
            ) : null}
            {followed
              ? answered
                  .filter(
                    (row) =>
                      gateLabel(row.gate_id).stageId === followed.stageId ||
                      (row.gate_id.startsWith("phase:") && gateLabel(row.gate_id).stageId === latestPhaseCheck?.phase),
                  )
                  .map((row) => (
                    <li key={row.gate_id} className="rounded border border-l-4 border-l-muted-foreground/30 bg-muted/30 px-3 py-2 text-xs">
                      <span className="font-medium">{gateLabel(row.gate_id).kind}</span>
                      {gateLabel(row.gate_id).revision > 0 ? (
                        <span className="text-muted-foreground"> · revision {gateLabel(row.gate_id).revision}</span>
                      ) : null}
                      <span className="text-muted-foreground"> · {row.updated_at.toISOString().slice(11, 16)}</span>
                      <p className={cn("mt-1 whitespace-pre-wrap", row.answer.startsWith("Changes requested") && "text-gate-foreground dark:text-gate")}>
                        {row.answer}
                      </p>
                    </li>
                  ))
              : null}
            {gate?.kind === "question" ? (
              <li key={gate.gateId}>
                <QuestionCard
                  runId={runId}
                  stageId={gate.stageId}
                  round={gate.round ?? 1}
                  maxRounds={MAX_QUESTION_ROUNDS}
                  questions={gate.questions ?? []}
                  fileText={questionsFile((gate.questions ?? []).map((question) => ({ ...question, answer: null })))}
                  canAnswer={roleAllows(role, "answer")}
                />
              </li>
            ) : gate ? (
              <li key={gate.gateId}>
                <GateCard
                  runId={runId}
                  kind={gate.kind}
                  stageId={gate.stageId}
                  revision={gate.revision}
                  maxRevisions={gate.maxRevisions}
                  options={gate.options}
                  laterStages={gate.laterStages}
                  error={gate.error}
                  canAnswer={roleAllows(role, "answer")}
                  suggestedFeedback={
                    gate.stageId !== followed?.stageId ? null : gate.kind === "phase-boundary" ? phaseFeedback : suggestedFeedback
                  }
                />
              </li>
            ) : null}
            {pendingGates.filter((gateId) => !gate || gateId.startsWith("learning:")).map((gateId) => (
              <li key={gateId} className="rounded border border-l-4 border-gate/50 border-l-gate bg-gate/10 p-3">
                <div className="flex items-center gap-2">
                  <NeedsApproval />
                  <span className="font-medium">{gateLabel(gateId).kind}</span>
                  {gateLabel(gateId).stageId ? <span className="text-muted-foreground">{gateLabel(gateId).stageId}</span> : null}
                </div>
                <p className="mt-2 text-xs text-muted-foreground">
                  {gateId.startsWith("learning:")
                    ? <>Answer learning questions from the worker for now: <code>learn {runId} …</code>.</>
                    : <>{gateUnavailable ?? "This gate cannot be answered here."} You can still answer from the worker: <code>answer {runId} &quot;…&quot;</code>.</>}
                </p>
              </li>
            ))}
          </ol>
          {detail ? <StageFacts detail={detail} /> : null}
        </section>

        <aside className="flex min-h-0 flex-col border-l" aria-label="Workspace">
          <nav className="flex flex-wrap gap-1 border-b p-2 text-xs">
            {tabs.map((item) => (
              <Link
                key={item.id}
                href={link({ tab: item.id === "products" ? undefined : item.id })}
                className={cn("rounded px-2 py-1", tab === item.id ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted")}
              >
                {item.label}
                {item.id === "discussion" && unread > 0 ? (
                  <span className="ml-1 rounded-full bg-brand px-1.5 text-[10px] font-semibold text-white" aria-label={`${unread} unread`}>
                    {unread}
                  </span>
                ) : null}
              </Link>
            ))}
          </nav>
          <div className="min-h-0 flex-1 overflow-y-auto p-3 text-sm">
            {tab === "discussion" && role ? (
              <DiscussionPanel
                runId={runId}
                viewer={person.id}
                canPost={roleAllows(role, "post")}
                canRedact={roleAllows(role, "redact")}
                members={await mentionables(header.spaceId)}
                artifacts={(await artifactsOf(runId, stagePhase))
                  .filter((artifact) => !artifact.superseded)
                  .map((artifact) => ({ key: artifact.key, title: artifact.title }))}
                stages={ran.map((stage) => stage.stageId)}
                search={{ thread: one(search.thread), status: one(search.status), q: one(search.q), anchor: one(search.anchor) }}
                link={link}
              />
            ) : (
              <Workspace tab={tab} runId={runId} stagePhase={stagePhase} selectedArtifact={one(search.artifact)} link={link} />
            )}
          </div>
        </aside>
      </div>
      )}
    </main>
  )
}

function StageFacts({ detail }: { detail: NonNullable<Awaited<ReturnType<typeof stageDetail>>> }) {
  return (
    <div className="flex flex-wrap gap-x-6 gap-y-1 border-t px-4 py-2 text-xs text-muted-foreground">
      <span>Attempt {detail.attempt ?? "-"}</span>
      {detail.sensors.map((sensor) => (
        <span key={sensor.sensorId}>
          {sensor.sensorId}{" "}
          <span
            className={cn(
              "font-medium",
              sensor.verdict === "passed" ? "text-emerald-600" : sensor.verdict === "failed" ? "text-red-600" : "text-amber-600",
            )}
          >
            {sensor.verdict === "passed" ? "PASS" : sensor.verdict === "failed" ? "FAIL" : "INCONCLUSIVE"}
          </span>{" "}
          ({sensor.severity})
        </span>
      ))}
      {detail.commit ? (
        <span>
          commit {detail.commit.commit ? detail.commit.commit.slice(0, 8) : "none"}
          {detail.commit.changes.length > 0 ? ` · ${detail.commit.changes.length} file(s)` : ""}
        </span>
      ) : null}
      {detail.gates.map((gate) => (
        <span key={gate.gateId}>
          {gate.kind}: {gate.status === "ANSWERED" ? `answered "${gate.answer ?? ""}"` : "open"}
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
  link,
}: {
  tab: (typeof tabs)[number]["id"]
  runId: string
  stagePhase: Map<string, string>
  selectedArtifact: string | undefined
  link: (next: Record<string, string | undefined>) => string
}) {
  if (tab === "products") {
    const artifacts = await artifactsOf(runId, stagePhase)
    const open = artifacts.find((artifact) => artifact.id === selectedArtifact)
    if (open) {
      return (
        <article className="space-y-2">
          <Link href={link({ artifact: undefined })} className="text-xs text-muted-foreground hover:underline">
            ← Work products
          </Link>
          <h2 className="font-medium">{open.title}</h2>
          <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>
              {open.type ?? "stage summary"} · by {open.producer ?? "unknown stage"} · v{open.version}
            </span>
            <Link href={link({ tab: "discussion", artifact: undefined, anchor: `artifact:${open.key}` })} className="ml-auto font-medium text-brand hover:underline">
              Discuss
            </Link>
          </p>
          <pre className="whitespace-pre-wrap rounded bg-muted/40 p-3 font-sans text-sm">{open.body}</pre>
        </article>
      )
    }
    const phases = ["initialization", "ideation", "inception", "construction", "operation"]
    return (
      <div className="space-y-4">
        {artifacts.length === 0 ? <p className="text-muted-foreground">No work products yet.</p> : null}
        {phases.map((phase) => {
          const inPhase = artifacts.filter((artifact) => (artifact.phaseId ?? "initialization") === phase)
          if (inPhase.length === 0) return null
          return (
            <section key={phase}>
              <h3 className={cn("mb-1 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide", phaseTone(phase).text)}>
                <span className={cn("size-2 rounded-full", phaseTone(phase).dot)} aria-hidden />
                {phase}
              </h3>
              <ul className="space-y-1">
                {inPhase.map((artifact) => (
                  <li key={artifact.id} className={cn(artifact.superseded && "opacity-50")}>
                    <Link href={link({ artifact: artifact.id })} className={cn("block rounded border border-l-4 p-2 hover:bg-muted", phaseTone(phase).rule)}>
                      <div className="truncate font-medium">{artifact.title}</div>
                      <div className="text-xs text-muted-foreground">
                        {artifact.type ?? "stage summary"} · by {artifact.producer ?? "?"}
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
  if (tab === "items") {
    const items = await itemsOf(runId)
    return items.length === 0 ? (
      <p className="text-muted-foreground">No derived items. Items come from typed blocks in requirements, stories, and designs.</p>
    ) : (
      <ul className="space-y-1">
        {items.map((item) => (
          <li key={`${item.type}:${item.slug}`} className="flex gap-2">
            <span className="rounded bg-muted px-1.5 text-xs">{item.type}</span>
            <span>{item.title}</span>
          </li>
        ))}
      </ul>
    )
  }
  if (tab === "files" || tab === "changes") {
    const changes = await changesOf(runId)
    if (!changes) return <p className="text-muted-foreground">This run has no bound repository, so there is no branch to show.</p>
    if (tab === "files") {
      return (
        <div className="space-y-2">
          <p className="text-xs text-muted-foreground">
            <code>{changes.branch}</code> against <code>{changes.base}</code>
          </p>
          {changes.files.length === 0 ? <p className="text-muted-foreground">No files changed yet.</p> : null}
          <ul className="space-y-0.5 font-mono text-xs">
            {changes.files.map((line) => (
              <li key={line}>{line.replace("\t", "  ")}</li>
            ))}
          </ul>
        </div>
      )
    }
    return changes.diff ? (
      <pre className="overflow-x-auto font-mono text-xs leading-relaxed">
        {changes.diff.split("\n").map((line, index) => (
          <div
            key={index}
            className={cn(
              line.startsWith("+") && !line.startsWith("+++") && "bg-emerald-50 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200",
              line.startsWith("-") && !line.startsWith("---") && "bg-red-50 text-red-900 dark:bg-red-950 dark:text-red-200",
              line.startsWith("@@") && "text-sky-700",
            )}
          >
            {line || " "}
          </div>
        ))}
      </pre>
    ) : (
      <p className="text-muted-foreground">No changes yet.</p>
    )
  }
  const timeline = await timelineOf(runId)
  return (
    <ol className="space-y-1 text-xs">
      {timeline.map((entry) => (
        <li key={entry.seq} className="flex gap-2">
          <span className="tabular-nums text-muted-foreground">{entry.at.slice(11, 19)}</span>
          <span className={cn("font-mono", entry.upstream ? "" : "text-muted-foreground")}>{entry.upstream ?? entry.type}</span>
          <span className="truncate text-muted-foreground">{entry.detail}</span>
        </li>
      ))}
    </ol>
  )
}
