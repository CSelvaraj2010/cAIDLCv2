"use client"

import { useRouter } from "next/navigation"
import { useEffect, useRef, useState } from "react"

/**
 * Subscribes to the run's live channel and refreshes the page as changes arrive, so every
 * panel stays a server render of the current records. No screen polls. The scope token comes
 * from the web server, which checks membership; it is refreshed before it expires.
 */
export function Live({ runId, realtimeUrl }: { runId: string; realtimeUrl: string | null }) {
  const router = useRouter()
  const [state, setState] = useState<"connecting" | "live" | "offline">(realtimeUrl ? "connecting" : "offline")
  const pending = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!realtimeUrl) return
    let socket: WebSocket | null = null
    let refresh: ReturnType<typeof setInterval> | null = null
    let closed = false
    let retry: ReturnType<typeof setTimeout> | null = null

    const token = async (): Promise<string | null> => {
      const response = await fetch(`/api/intents/${encodeURIComponent(runId)}/token`, { method: "POST" })
      if (!response.ok) return null
      return ((await response.json()) as { token: string }).token
    }

    const connect = async () => {
      const first = await token().catch(() => null)
      if (!first || closed) {
        setState("offline")
        return
      }
      socket = new WebSocket(`${realtimeUrl}?token=${encodeURIComponent(first)}`)
      socket.onopen = () => setState("live")
      socket.onmessage = (message) => {
        const data = JSON.parse(String(message.data)) as { type: string }
        if (data.type !== "change") return
        // Many rows can land at once; refresh once per burst.
        if (pending.current) clearTimeout(pending.current)
        pending.current = setTimeout(() => router.refresh(), 400)
      }
      socket.onclose = () => {
        setState("offline")
        if (refresh) clearInterval(refresh)
        if (!closed) retry = setTimeout(connect, 3000)
      }
      refresh = setInterval(async () => {
        const next = await token().catch(() => null)
        if (next && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "refresh", token: next }))
      }, 8 * 60 * 1000)
    }
    void connect()
    return () => {
      closed = true
      if (refresh) clearInterval(refresh)
      if (retry) clearTimeout(retry)
      if (pending.current) clearTimeout(pending.current)
      socket?.close()
    }
  }, [realtimeUrl, router, runId])

  const label = state === "live" ? "Live" : state === "connecting" ? "Connecting" : "Not live"
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground" title="Updates arrive as the run records them">
      <span className={`size-2 rounded-full ${state === "live" ? "bg-emerald-500" : state === "connecting" ? "bg-amber-400" : "bg-zinc-400"}`} />
      {label}
    </span>
  )
}
