"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { WebsocketProvider } from "y-websocket"
import * as Y from "yjs"

export type SharedFields = {
  scopeId: string | null
  depth: string | null
  testStrategy: string | null
  skipStages: string[]
  attachmentsVersion: number
  /** The agent CLI chosen for this intent (slice 39). */
  cli: string | null
}

export type Peer = {
  clientId: number
  name: string
  color: string
  field: string | null
}

const colors = [
  "#6366f1",
  "#0ea5e9",
  "#10b981",
  "#f59e0b",
  "#ef4444",
  "#8b5cf6",
  "#ec4899",
  "#14b8a6",
]

function readFields(map: Y.Map<unknown>): SharedFields {
  const str = (key: string) => {
    const value = map.get(key)
    return typeof value === "string" && value.length > 0 ? value : null
  }
  const skip = map.get("skipStages")
  const version = map.get("attachmentsVersion")
  return {
    scopeId: str("scopeId"),
    depth: str("depth"),
    testStrategy: str("testStrategy"),
    skipStages: Array.isArray(skip)
      ? skip.filter((item): item is string => typeof item === "string")
      : [],
    attachmentsVersion: typeof version === "number" ? version : 0,
    cli: str("cli"),
  }
}

/**
 * A draft's shared Yjs document on the realtime server (slice 17). Returns null fields until it syncs,
 * so the form keeps its saved values (and its own saves) when co-editing is unavailable.
 */
export function useSharedDraft(draftId: string, realtimeUrl: string | null) {
  const [synced, setSynced] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const [fields, setFields] = useState<SharedFields | null>(null)
  const [peers, setPeers] = useState<Peer[]>([])
  const [me, setMe] = useState<number | null>(null)
  const docRef = useRef<Y.Doc | null>(null)
  const providerRef = useRef<WebsocketProvider | null>(null)

  useEffect(() => {
    if (!realtimeUrl) return
    const base = realtimeUrl.replace(/\/ws\/?$/, "") + "/yjs"
    const doc = new Y.Doc()
    docRef.current = doc
    const ytext = doc.getText("text")
    const map = doc.getMap<unknown>("draft")
    let closed = false
    let name = "member"

    const token = async (): Promise<string | null> => {
      const response = await fetch(
        `/api/drafts/${encodeURIComponent(draftId)}/token`,
        { method: "POST" }
      )
      if (!response.ok) return null
      const body = (await response.json()) as { token: string; name: string }
      name = body.name
      return body.token
    }

    const onText = () => setText(ytext.toString())
    const onMap = () => setFields(readFields(map))
    ytext.observe(onText)
    map.observe(onMap)

    const connect = async () => {
      const first = await token().catch(() => null)
      if (!first || closed) return
      const provider = new WebsocketProvider(base, `draft:${draftId}`, doc, {
        params: { token: first },
        disableBc: true,
      })
      providerRef.current = provider
      setMe(doc.clientID)
      provider.awareness.setLocalStateField("user", {
        name,
        color: colors[doc.clientID % colors.length],
        field: null,
      })
      provider.on("sync", (isSynced: boolean) => {
        setSynced(isSynced)
        if (isSynced) {
          onText()
          onMap()
        }
      })
      const onAwareness = () => {
        const list: Peer[] = []
        provider.awareness.getStates().forEach((state, clientId) => {
          const user = state.user as
            { name?: string; color?: string; field?: string | null } | undefined
          if (!user?.name) return
          list.push({
            clientId,
            name: user.name,
            color: user.color ?? colors[0]!,
            field: user.field ?? null,
          })
        })
        setPeers(list)
      }
      provider.awareness.on("change", onAwareness)
      onAwareness()
      // A lapsed grant closes the socket with 4001; reconnect with a fresh token on the same document.
      provider.on("connection-close", (event: CloseEvent | null) => {
        if (event?.code !== 4001 || closed) return
        provider.destroy()
        void connect()
      })
    }
    void connect()

    return () => {
      closed = true
      ytext.unobserve(onText)
      map.unobserve(onMap)
      const provider = providerRef.current
      providerRef.current = null
      provider?.awareness.setLocalState(null)
      provider?.destroy()
      provider?.awareness.destroy()
      doc.destroy()
      docRef.current = null
    }
  }, [draftId, realtimeUrl])

  /** Applies the textarea's new value as the smallest edit, so concurrent typing merges. */
  const editText = useCallback((next: string) => {
    const doc = docRef.current
    if (!doc) return
    const ytext = doc.getText("text")
    const prev = ytext.toString()
    if (prev === next) return
    let start = 0
    while (
      start < prev.length &&
      start < next.length &&
      prev[start] === next[start]
    )
      start++
    let end = 0
    while (
      end < prev.length - start &&
      end < next.length - start &&
      prev[prev.length - 1 - end] === next[next.length - 1 - end]
    )
      end++
    doc.transact(() => {
      const removed = prev.length - start - end
      if (removed > 0) ytext.delete(start, removed)
      const inserted = next.slice(start, next.length - end)
      if (inserted) ytext.insert(start, inserted)
    }, "local")
  }, [])

  const setField = useCallback((key: keyof SharedFields, value: unknown) => {
    const doc = docRef.current
    if (!doc) return
    doc.getMap<unknown>("draft").set(key, value === null ? "" : value)
  }, [])

  const setFocus = useCallback((field: string | null) => {
    const provider = providerRef.current
    const user = provider?.awareness.getLocalState()?.user as
      Record<string, unknown> | undefined
    if (provider && user)
      provider.awareness.setLocalStateField("user", { ...user, field })
  }, [])

  /** Where a text offset sits relative to the shared text, to keep a cursor in place across remote edits. */
  const anchor = useCallback((index: number): Y.RelativePosition | null => {
    const doc = docRef.current
    return doc
      ? Y.createRelativePositionFromTypeIndex(doc.getText("text"), index)
      : null
  }, [])
  const resolve = useCallback(
    (position: Y.RelativePosition | null): number | null => {
      const doc = docRef.current
      if (!doc || !position) return null
      return (
        Y.createAbsolutePositionFromRelativePosition(position, doc)?.index ??
        null
      )
    },
    []
  )

  return {
    live: synced,
    text: synced ? text : null,
    fields: synced ? fields : null,
    peers,
    me,
    editText,
    setField,
    setFocus,
    anchor,
    resolve,
  }
}
