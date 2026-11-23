import Link from "next/link"
import { cn } from "@workspace/ui/lib/utils"
import type { Audit, AuditEvent } from "@/lib/audit"

const verdictTone: Record<string, string> = {
  passed: "bg-phase-operation/15 text-phase-operation",
  PASS: "bg-phase-operation/15 text-phase-operation",
  failed: "bg-destructive/15 text-destructive",
  FAIL: "bg-destructive/15 text-destructive",
}

function Verdict({ value }: { value: string }) {
  return (
    <span className={cn("rounded px-1.5 py-0.5 text-[11px] font-semibold", verdictTone[value] ?? "bg-muted text-muted-foreground")}>
      {value === "could_not_run" ? "inconclusive" : value}
    </span>
  )
}

function Section({ id, title, note, children }: { id: string; title: string; note?: string; children: React.ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-2">
      <div>
        <h2 id={id} className="font-semibold">
          {title}
        </h2>
        {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
      </div>
      {children}
    </section>
  )
}

/**
 * The run's audit (slice 22): how it was configured, what the agents read through the graph, whether the
 * graph derived cleanly, what the structure and coverage checks found, and every recorded event under its
 * upstream AI-DLC name. Bodies, prompts and answers are never shown here.
 */
export function AuditView({
  data,
  category,
  categoryLink,
}: {
  data: Audit
  category: string | undefined
  categoryLink: (category: string | undefined) => string
}) {
  const shown: AuditEvent[] = category ? data.events.filter((event) => event.category === category) : data.events
  const settings = data.runtime.settings
  const automation = (settings?.automation ?? null) as {
    autoStart?: { on?: boolean }
    autoApprovePlans?: { on?: boolean }
  } | null
  return (
    <div className="min-h-0 flex-1 space-y-8 overflow-y-auto p-5 text-sm">
      <Section id="runtime" title="Runtime" note="What this run was pinned to when it started. A later change to the space leaves it as it was.">
        <dl className="grid gap-x-6 gap-y-1.5 text-xs sm:grid-cols-[10rem_minmax(0,1fr)]">
          <dt className="text-muted-foreground">Workflow</dt>
          <dd>{data.runtime.workflow ?? "not recorded"}</dd>
          <dt className="text-muted-foreground">Engine version</dt>
          <dd>{data.runtime.engineVersion ?? "before versions were recorded"}</dd>
          <dt className="text-muted-foreground">Scope</dt>
          <dd>{data.runtime.scopeId ?? "none"}</dd>
          <dt className="text-muted-foreground">CLI and model</dt>
          <dd>
            {settings ? `${String(settings.cli)} / ${String(settings.model)}` : "no settings snapshot"}
          </dd>
          {settings ? (
            <>
              <dt className="text-muted-foreground">Park release</dt>
              <dd>{String(settings.parkReleaseSeconds)}s</dd>
              <dt className="text-muted-foreground">Parallelism, PRs</dt>
              <dd>
                {String(settings.parallelism)}, {String(settings.prStrategy)}
              </dd>
              <dt className="text-muted-foreground">Board automation</dt>
              <dd>
                Auto-start {automation?.autoStart?.on ? "on" : "off"}, Auto-approve plans {automation?.autoApprovePlans?.on ? "on" : "off"}
              </dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">Branch</dt>
          <dd className="font-mono">{data.runtime.branch ?? "no repository bound"}</dd>
          {data.runtime.startedBy ? (
            <>
              <dt className="text-muted-foreground">Started</dt>
              <dd>{data.runtime.startedBy}</dd>
            </>
          ) : null}
          {data.runtime.restartOf ? (
            <>
              <dt className="text-muted-foreground">Restart of</dt>
              <dd>
                <Link href={`/intents/${data.runtime.restartOf}?tab=audit`} className="font-mono text-brand hover:underline">
                  {data.runtime.restartOf}
                </Link>
              </dd>
            </>
          ) : null}
        </dl>
      </Section>

      <Section
        id="reads"
        title="Graph reads"
        note="Every tool call the agents made through the caidlc MCP server: what they read, and how often. Only the id or query is kept, never what was written."
      >
        {data.readTotals.calls === 0 ? (
          <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
            No tool calls recorded. Runs started before slice 22 did not record them.
          </p>
        ) : (
          <>
            <p className="text-xs">
              {data.readTotals.calls} calls: {data.readTotals.reads} reads, {data.readTotals.writes} writes
              {data.readTotals.failed > 0 ? <span className="text-destructive">, {data.readTotals.failed} refused or failed</span> : null}.
            </p>
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full text-xs">
                <thead className="bg-muted/40 text-muted-foreground">
                  <tr>
                    <th className="px-3 py-1.5 text-left font-normal">Stage</th>
                    <th className="px-3 py-1.5 text-right font-normal">Calls</th>
                    <th className="px-3 py-1.5 text-left font-normal">Tools</th>
                    <th className="px-3 py-1.5 text-left font-normal">Most read</th>
                  </tr>
                </thead>
                <tbody>
                  {data.reads.map((stage) => (
                    <tr key={`${stage.stageId}${stage.reviewer ? "~review" : ""}`} className="border-t align-top">
                      <td className="px-3 py-1.5">
                        {stage.stageId}
                        {stage.reviewer ? <span className="ml-1 text-muted-foreground">(reviewer)</span> : null}
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{stage.calls}</td>
                      <td className="px-3 py-1.5">
                        <span className="flex flex-wrap gap-1">
                          {stage.tools.map((tool) => (
                            <span
                              key={tool.tool}
                              className={cn(
                                "rounded border px-1.5 py-0.5 font-mono text-[11px]",
                                tool.writes && "border-brand/40 text-brand",
                                tool.failed > 0 && "border-destructive/40",
                              )}
                              title={`${tool.calls} call(s), ${tool.ms}ms${tool.failed ? `, ${tool.failed} failed` : ""}`}
                            >
                              {tool.tool} ×{tool.calls}
                            </span>
                          ))}
                        </span>
                      </td>
                      <td className="px-3 py-1.5">
                        {stage.targets.length === 0 ? (
                          <span className="text-muted-foreground">-</span>
                        ) : (
                          <span className="flex flex-wrap gap-1">
                            {stage.targets.slice(0, 6).map((target) => (
                              <span key={target.target} className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
                                {target.target}
                                {target.calls > 1 ? ` ×${target.calls}` : ""}
                              </span>
                            ))}
                          </span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </Section>

      <Section
        id="derivation"
        title="Derivation health"
        note="Each current artifact as the knowledge graph read it. A typed document with no sections was stored but gave the graph nothing to trace. Stage summaries are prose and are not split."
      >
        {data.derivation.nodes.length === 0 ? (
          <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">No current artifacts yet.</p>
        ) : (
          <>
            <p className="text-xs">
              {data.derivation.nodes.length} current artifact(s), {data.derivation.edges} link(s) between them
              {data.derivation.empty.length > 0 ? (
                <span className="text-destructive">, {data.derivation.empty.length} typed document(s) with no sections</span>
              ) : (
                ", every typed document derived"
              )}
              .
            </p>
            <div className="grid gap-1.5 sm:grid-cols-2 xl:grid-cols-3">
              {data.derivation.nodes.map((node) => (
                <div
                  key={node.id}
                  className={cn(
                    "flex items-center gap-2 rounded border px-2 py-1 text-xs",
                    node.type === null && "text-muted-foreground",
                    node.type !== null && node.sections === 0 && "border-destructive/40 bg-destructive/5",
                  )}
                >
                  <span className="min-w-0 flex-1 truncate" title={node.key}>
                    {node.title}
                  </span>
                  <span className="shrink-0 tabular-nums text-muted-foreground">
                    {node.type === null ? "summary" : `${node.sections} sections, ${node.items} items`}, v{node.version}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </Section>

      <Section
        id="contract"
        title="Structure contract and coverage"
        note="The structure sensors on each stage's document, and every phase check with its findings."
      >
        {data.contract.length === 0 && data.coverage.length === 0 ? (
          <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">No checks have run yet.</p>
        ) : null}
        {data.contract.length > 0 ? (
          <div className="overflow-x-auto rounded-md border">
            <table className="w-full text-xs">
              <thead className="bg-muted/40 text-muted-foreground">
                <tr>
                  <th className="px-3 py-1.5 text-left font-normal">Stage</th>
                  <th className="px-3 py-1.5 text-left font-normal">Sensor</th>
                  <th className="px-3 py-1.5 text-left font-normal">Verdict</th>
                  <th className="px-3 py-1.5 text-left font-normal">Detail</th>
                </tr>
              </thead>
              <tbody>
                {data.contract.map((row) => (
                  <tr key={`${row.stageId}:${row.sensorId}`} className="border-t align-top">
                    <td className="px-3 py-1.5">{row.stageId}</td>
                    <td className="px-3 py-1.5 font-mono">
                      {row.sensorId} <span className="text-muted-foreground">({row.severity})</span>
                    </td>
                    <td className="px-3 py-1.5">
                      <Verdict value={row.verdict} />
                    </td>
                    <td className="max-w-md px-3 py-1.5 text-muted-foreground">
                      <span className="line-clamp-2" title={row.detail}>
                        {row.detail}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        {data.coverage.map((check, index) => (
          <div key={`${check.phase}-${index}`} className="rounded-md border p-3 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">Phase check: {check.phase}</span>
              <Verdict value={check.verdict} />
              {check.coverage.map((row) => (
                <span key={row.label} className={cn("text-muted-foreground", row.covered < row.total && "text-destructive")}>
                  {row.label} {row.covered}/{row.total}
                </span>
              ))}
            </div>
            {check.findings.length > 0 ? (
              <ul className="mt-1.5 list-disc space-y-0.5 pl-4">
                {check.findings.map((finding, at) => (
                  <li key={at} className={finding.severity === "blocking" ? "text-destructive" : "text-muted-foreground"}>
                    {finding.message}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-1 text-muted-foreground">No findings.</p>
            )}
          </div>
        ))}
      </Section>

      <Section
        id="events"
        title="Audit log"
        note="Every event this run recorded, under its upstream AI-DLC name where it has one. Platform records have no upstream counterpart."
      >
        <nav aria-label="Event category" className="flex flex-wrap gap-1.5 text-xs">
          <Link
            href={categoryLink(undefined)}
            aria-current={category ? undefined : "page"}
            className={cn("rounded-full border px-2 py-0.5", !category ? "border-brand bg-brand/10 font-medium" : "hover:bg-muted")}
          >
            All {data.events.length}
          </Link>
          {data.categories.map((item) => (
            <Link
              key={item.category}
              href={categoryLink(item.category)}
              aria-current={category === item.category ? "page" : undefined}
              className={cn(
                "rounded-full border px-2 py-0.5",
                category === item.category ? "border-brand bg-brand/10 font-medium" : "hover:bg-muted",
              )}
            >
              {item.category} {item.count}
            </Link>
          ))}
        </nav>
        <div className="overflow-x-auto rounded-md border">
          <table className="w-full text-xs">
            <thead className="bg-muted/40 text-muted-foreground">
              <tr>
                <th className="px-3 py-1.5 text-right font-normal">#</th>
                <th className="px-3 py-1.5 text-left font-normal">At</th>
                <th className="px-3 py-1.5 text-left font-normal">Upstream</th>
                <th className="px-3 py-1.5 text-left font-normal">Recorded as</th>
                <th className="px-3 py-1.5 text-left font-normal">Detail</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((event) => (
                <tr key={event.seq} className="border-t align-top">
                  <td className="px-3 py-1 text-right tabular-nums text-muted-foreground">{event.seq}</td>
                  <td className="px-3 py-1 tabular-nums whitespace-nowrap">{event.at.slice(11, 19)}</td>
                  <td className="px-3 py-1 font-mono">{event.upstream ?? <span className="text-muted-foreground">-</span>}</td>
                  <td className="px-3 py-1 font-mono text-muted-foreground">{event.type}</td>
                  <td className="max-w-lg px-3 py-1">
                    <span className="line-clamp-2">{event.detail}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Section>
    </div>
  )
}
