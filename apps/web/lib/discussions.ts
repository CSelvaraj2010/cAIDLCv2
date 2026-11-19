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
