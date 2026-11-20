import "server-only"

import { PostgresNotifications } from "@caidlc/space"
import { pool } from "@/lib/db"

let migrated: Promise<void> | null = null

/** A person's notifications (slice 20). The table is created on first use. */
export async function notifications(): Promise<PostgresNotifications> {
  const store = new PostgresNotifications(pool())
  if (!migrated) {
    migrated = store.migrate().catch((error: unknown) => {
      migrated = null
      throw error
    })
  }
  await migrated
  return store
}
