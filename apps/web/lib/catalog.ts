import "server-only"

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { PostgresCatalog } from "@caidlc/catalog"
import { Pool } from "pg"

const globalPool = globalThis as { caidlcPool?: Pool }

function loadEnvFile(): void {
  const envPath = resolve(dirname(fileURLToPath(import.meta.url)), "../../../.env")
  let text: string
  try {
    text = readFileSync(envPath, "utf8")
  } catch {
    return
  }
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue
    }
    const splitAt = trimmed.indexOf("=")
    if (splitAt <= 0) {
      continue
    }
    const key = trimmed.slice(0, splitAt).trim()
    if (process.env[key] === undefined) {
      process.env[key] = trimmed.slice(splitAt + 1).trim()
    }
  }
}

export function catalog(): PostgresCatalog {
  loadEnvFile()
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required")
  }
  if (!globalPool.caidlcPool) {
    globalPool.caidlcPool = new Pool({ connectionString: databaseUrl, max: 4 })
  }
  return new PostgresCatalog(globalPool.caidlcPool)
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
