import { cn } from "@workspace/ui/lib/utils"
import { phaseTone } from "@/lib/phase"

export type PhaseCheckView = {
  phase: string
  nextPhase: string | null
  verdict: "PASS" | "FAIL"
  revision: number
  coverage: { label: string; covered: number; total: number }[]
  findings: { severity: "blocking" | "warning"; kind: string; stageId: string | null; message: string }[]
}

/**
 * Upstream's phase-check-<phase>.md as a card: the verdict, the coverage table, and the findings.
 * A FAIL stops the transition until a person decides at the phase-boundary gate.
 */
export function PhaseCheckCard({ check, earlier }: { check: PhaseCheckView; earlier: number }) {
  const pass = check.verdict === "PASS"
  const tone = phaseTone(check.phase)
  return (
    <section
      aria-label={`Phase check: ${check.phase}`}
      className={cn("rounded-md border border-l-4 p-3 text-sm", pass ? "border-l-phase-operation bg-phase-operation/5" : "border-l-destructive bg-destructive/5")}
    >
      <header className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-xs font-semibold",
            pass ? "bg-phase-operation/15 text-phase-operation" : "bg-destructive/15 text-destructive",
          )}
        >
          {check.verdict}
        </span>
        <span className="font-medium">Phase check</span>
        <span className={cn("inline-flex items-center gap-1 rounded px-1.5 text-xs font-medium", tone.soft, tone.text)}>
          <span className={cn("size-1.5 rounded-full", tone.dot)} aria-hidden />
          {check.phase}
        </span>
        {check.nextPhase ? <span className="text-xs text-muted-foreground">→ {check.nextPhase}</span> : null}
        <span className="text-xs text-muted-foreground">
          {check.revision > 0 ? `after revision ${check.revision}` : ""}
          {earlier > 0 ? `${check.revision > 0 ? " · " : ""}${earlier} earlier` : ""}
        </span>
      </header>
      <table className="mt-2 w-full text-xs">
        <tbody>
          {check.coverage.map((row) => {
            const percent = row.total === 0 ? null : Math.round((row.covered / row.total) * 100)
            return (
              <tr key={row.label} className="border-t first:border-t-0">
                <td className="py-1 pr-2">{row.label}</td>
                <td className="py-1 pr-2 text-right font-mono">
                  {row.covered}/{row.total}
                </td>
                <td className="w-28 py-1">
                  <span className="block h-1.5 rounded-full bg-muted-foreground/20" aria-hidden>
                    <span
                      className={cn("block h-1.5 rounded-full", percent === 100 || percent === null ? "bg-phase-operation" : "bg-destructive")}
                      style={{ width: `${percent ?? 100}%` }}
                    />
                  </span>
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
      {check.findings.length > 0 ? (
        <ul className="mt-2 space-y-1 text-xs">
          {check.findings.map((finding, index) => (
            <li key={index} className="flex gap-2">
              <span
                className={cn(
                  "shrink-0 rounded px-1.5 py-0.5 font-semibold",
                  finding.severity === "blocking" ? "bg-destructive/15 text-destructive" : "bg-gate/25 text-gate-foreground dark:text-gate",
                )}
              >
                {finding.kind}
              </span>
              <span>{finding.message}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">No findings. The run crossed into the next phase.</p>
      )}
    </section>
  )
}
