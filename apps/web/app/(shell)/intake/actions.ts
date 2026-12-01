"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { AccessDenied, authorize } from "@/lib/auth"
import { shellContext } from "@/lib/current-space"
import { drafts } from "@/lib/drafts"
import { sessionHeader } from "@/lib/session"
import { spaceStore } from "@/lib/settings"
import { startRun, trackerIssueIntent, WorkerUnavailable } from "@/lib/worker"

export type AcceptState = { error?: string }

/**
 * Accepts a tracker issue (ADR 0006): its title, description and comments become the intent's text and
 * its key the intent's tracker. With Auto-start on (ADR 0007) the run starts at once with the default
 * scope; otherwise a draft opens in Compose.
 */
export async function acceptIssueAction(key: string, kind: "linear" | "jira" | undefined, _previous: AcceptState): Promise<AcceptState> {
  let destination: string
  try {
    const { space } = await shellContext()
    if (!space) return { error: "You are not a member of any space yet." }
    const { person } = await authorize(space.id, "start-intent")
    // The tab the issue was listed on names its tracker (slice 43: Linear and Jira can both be linked).
    const issue = await trackerIssueIntent(space.id, key, kind)
    const automation = (await (await spaceStore()).get(space.id))?.settings.automation
    if (automation?.autoStart.on && automation.defaultScopeId) {
      const started = await startRun({
        text: issue.text,
        scopeId: automation.defaultScopeId,
        spaceId: space.id,
        startedBy: person.id,
        autoStarted: true,
        tracker: issue.tracker,
        ...(issue.files?.length ? { attachments: issue.files } : {}),
      })
      for (let tries = 0; tries < 40 && !(await sessionHeader(started.runId)); tries++) {
        await new Promise((resolve) => setTimeout(resolve, 250))
      }
      destination = `/intents/${started.runId}`
    } else {
      const draft = await (await drafts()).create(space.id, person.id, { text: issue.text, tracker: issue.tracker, attachments: issue.files ?? [], trackerFiles: issue.attachments })
      destination = `/intents/new/${draft.id}`
    }
  } catch (error) {
    if (error instanceof AccessDenied) return { error: "Your role in this space cannot start intents." }
    if (error instanceof WorkerUnavailable) return { error: error.message }
    return { error: error instanceof Error ? error.message : "The issue could not be accepted." }
  }
  revalidatePath("/intake")
  revalidatePath("/work")
  redirect(destination)
}
