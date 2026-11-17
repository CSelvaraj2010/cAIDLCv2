import { cn } from "@workspace/ui/lib/utils"

export type ReviewView = {
  iteration: number
  reviewer: string
  reviewClass: "adversarial" | "advisory"
  artifactType: string
  artifactVersion: number
  verdict: "READY" | "NOT-READY"
  ruleVerdict: "READY" | "NOT-READY"
  findings: { severity: "Critical" | "Major" | "Minor"; location: string; finding: string; requiredAction: string }[]
  prior: { id: string; now: "Fixed" | "Still applies"; severity: "Critical" | "Major" | "Minor"; note: string }[]
  summary: string
}

const severityTone: Record<string, string> = {
  Critical: "bg-destructive/15 text-destructive",
  Major: "bg-gate/25 text-gate-foreground dark:text-gate",
  Minor: "bg-muted text-muted-foreground",
}

/**
 * A stage reviewer's verdict and findings, as the person reads them before approving.
 * Advisory reviews inform the gate; adversarial ones already sent NOT-READY work back.
 */
export function ReviewCard({ review, earlier }: { review: ReviewView; earlier: number }) {
  const ready = review.verdict === "READY"
  return (
    <section
      aria-label={`Review by ${review.reviewer}`}
      className={cn(
        "rounded-md border border-l-4 p-3 text-sm",
        ready ? "border-l-phase-operation bg-phase-operation/5" : "border-l-destructive bg-destructive/5",
      )}
    >
      <header className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            "rounded-full px-2 py-0.5 text-xs font-semibold",
            ready ? "bg-phase-operation/15 text-phase-operation" : "bg-destructive/15 text-destructive",
          )}
        >
          {review.verdict}
        </span>
        <span className="font-medium">Review of {review.artifactType}</span>
        <span className="text-xs text-muted-foreground">
          v{review.artifactVersion} · {review.reviewer} · {review.reviewClass}
          {review.iteration > 1 ? ` · pass ${review.iteration}` : ""}
          {earlier > 0 ? ` · ${earlier} earlier` : ""}
        </span>
      </header>
      <p className="mt-1 text-xs text-muted-foreground">
        {review.reviewClass === "advisory"
          ? "Advisory: this informs your decision; it does not block approval."
          : "Adversarial: a NOT-READY review sends the stage back to its author before the gate."}
        {review.verdict !== review.ruleVerdict ? ` The findings alone would read ${review.ruleVerdict}.` : ""}
      </p>
      {review.summary ? <p className="mt-2">{review.summary}</p> : null}
      {review.findings.length > 0 ? (
        <table className="mt-2 w-full text-xs">
          <thead className="text-left text-muted-foreground">
            <tr>
              <th className="py-1 pr-2 font-medium">Severity</th>
              <th className="py-1 pr-2 font-medium">Finding</th>
              <th className="py-1 font-medium">Required action</th>
            </tr>
          </thead>
          <tbody>
            {review.findings.map((finding, index) => (
              <tr key={index} className="border-t align-top">
                <td className="py-1.5 pr-2">
                  <span className={cn("rounded px-1.5 py-0.5 font-semibold", severityTone[finding.severity])}>{finding.severity}</span>
                </td>
                <td className="py-1.5 pr-2">
                  <div>{finding.finding}</div>
                  <div className="mt-0.5 font-mono text-[10px] text-muted-foreground">{finding.location}</div>
                </td>
                <td className="py-1.5">{finding.requiredAction}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">No new findings.</p>
      )}
      {review.prior.length > 0 ? (
        <ul className="mt-2 space-y-0.5 text-xs">
          {review.prior.map((item) => (
            <li key={item.id}>
              <span className="font-mono">{item.id}</span> {item.now === "Fixed" ? "✓ fixed" : "still applies"} ({item.severity})
              {item.note ? ` · ${item.note}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
