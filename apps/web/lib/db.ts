import "server-only"

import { readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { Pool } from "pg"

const globalPool = globalThis as { caidlcPool?: Pool }

/** Reads the repo root .env once, without overriding variables already set. */
export function loadEnvFile(): void {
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

/** One pool for the web server. The browser never sees the database url. */
export function pool(): Pool {
  loadEnvFile()
  const databaseUrl = process.env.DATABASE_URL
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is required")
  }
  if (!globalPool.caidlcPool) {
    globalPool.caidlcPool = new Pool({ connectionString: databaseUrl, max: 4 })
  }
  return globalPool.caidlcPool
}
