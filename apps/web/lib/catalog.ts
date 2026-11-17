import "server-only"

import { PostgresCatalog } from "@caidlc/catalog"
import { pool } from "@/lib/db"

export function catalog(): PostgresCatalog {
  return new PostgresCatalog(pool())
}

export function publicDatabaseError(error: unknown): string {
  const message = error instanceof Error ? error.message : "The catalog could not be read."
  if (
    message.includes("DATABASE_URL") ||
    /postgres:\/\//i.test(message) ||
    /password/i.test(message)
  ) {
    return "The catalog database is unavailable."
  }
  return message.slice(0, 300)
}
