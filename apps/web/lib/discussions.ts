import "server-only"

import { mentionHandle, type Mentionable } from "@caidlc/core"
import { PostgresDiscussions } from "@caidlc/space"
import { membership } from "@/lib/auth"
import { pool } from "@/lib/db"

let migrated: Promise<void> | null = null

/** Discussions (slice 18). The tables are created on first use. */
export async function discussions(): Promise<PostgresDiscussions> {
  const store = new PostgresDiscussions(pool())
  if (!migrated) {
    migrated = store.migrate().catch((error: unknown) => {
      migrated = null
      throw error
    })
  }
  await migrated
  return store
}

/** The space's active members who can be @mentioned, by the local part of their email. */
export async function mentionables(spaceId: string): Promise<Mentionable[]> {
  const store = await membership()
  const members = await store.members(spaceId)
  const people: Mentionable[] = []
  for (const member of members) {
    if (member.status !== "ACTIVE" || !member.personId) continue
    const person = await store.person(member.personId)
    people.push({
      personId: member.personId,
      handle: mentionHandle(member.email),
      name: person?.name ?? member.email.split("@")[0] ?? member.email,
    })
  }
  return people
}

/** Names for the people a thread's records name (resolver, redactor), members or not; Quorum by its own. */
export async function personNames(ids: readonly (string | null)[]): Promise<Map<string, string>> {
  const names = new Map<string, string>([["quorum", "Quorum"]])
  const store = await membership()
  for (const id of new Set(ids)) {
    if (!id || names.has(id)) continue
    const person = await store.person(id).catch(() => undefined)
    if (person) names.set(id, person.name ?? person.email.split("@")[0] ?? "a member")
  }
  return names
}
