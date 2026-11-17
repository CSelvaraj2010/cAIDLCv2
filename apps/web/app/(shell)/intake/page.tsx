/** Mastra's Intake: tracker issues waiting to become intents. Arrives with Linear, then Jira (slices 27, 27b). */
export default function IntakePage() {
  return (
    <main className="mx-auto max-w-3xl space-y-3 p-6 text-sm">
      <h1 className="text-xl font-semibold">Intake</h1>
      <p className="rounded-md border border-dashed p-6 text-muted-foreground">
        Linear issues appear here once a space is linked to a Linear workspace; Jira follows.
      </p>
    </main>
  )
}
