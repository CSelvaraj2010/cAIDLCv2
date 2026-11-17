/** Mastra's Review board: one card per pull request. Arrives with hosted delivery (slices 24 to 26). */
export default function ReviewPage() {
  return (
    <main className="mx-auto max-w-3xl space-y-3 p-6 text-sm">
      <h1 className="text-xl font-semibold">Review</h1>
      <p className="rounded-md border border-dashed p-6 text-muted-foreground">
        Pull requests appear here once intents deliver to GitHub or Azure DevOps. Until then each run's branch is on its
        intent page.
      </p>
    </main>
  )
}
