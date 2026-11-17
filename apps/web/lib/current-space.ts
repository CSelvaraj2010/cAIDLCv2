import "server-only"

import { cookies } from "next/headers"
import { requireViewer } from "@/lib/auth"
import { pickSpace, spacesFor, type SpaceSummary } from "@/lib/runs"

export const SPACE_COOKIE = "caidlc_space"

/** The viewer, the spaces they can open, and the one the shell is showing. */
export async function shellContext(): Promise<{
  person: Awaited<ReturnType<typeof requireViewer>>
  spaces: SpaceSummary[]
  space: SpaceSummary | undefined
}> {
  const person = await requireViewer()
  const spaces = await spacesFor(person)
  const requested = (await cookies()).get(SPACE_COOKIE)?.value
  return { person, spaces, space: pickSpace(spaces, requested) }
}
