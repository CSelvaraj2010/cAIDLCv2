export const dynamic = "force-dynamic"

/** The sample's Platform Settings. Its tabs arrive with slice 31; this page names them. */
export default function PlatformSettingsPage() {
  const tabs = [
    { label: "Users", note: "everyone with a sign-in, and who is a platform admin" },
    { label: "Agents", note: "CLIs and models offered to spaces" },
    { label: "Environments", note: "published toolchain images" },
    { label: "Source Control", note: "GitHub and Azure DevOps connections" },
    { label: "Trackers", note: "Linear, then Jira" },
  ]
  return (
    <main className="mx-auto max-w-3xl space-y-4 p-6 text-sm">
      <h1 className="text-xl font-semibold">Platform settings</h1>
      <p className="text-muted-foreground">These apply to every space. They arrive with slice 31.</p>
      <ul className="divide-y rounded-md border">
        {tabs.map((tab) => (
          <li key={tab.label} className="flex items-center justify-between p-3">
            <span className="font-medium text-muted-foreground">{tab.label}</span>
            <span className="text-xs text-muted-foreground">{tab.note}</span>
          </li>
        ))}
      </ul>
    </main>
  )
}
