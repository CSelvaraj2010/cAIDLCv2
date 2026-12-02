"use client"

import { useRouter } from "next/navigation"
import { useEffect, useRef, useState, useTransition } from "react"
import type { RelativePosition } from "yjs"
import { Button } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import {
  composeWithAiAction,
  discardDraftAction,
  removeAttachmentAction,
  saveDraftAction,
  startDraftAction,
  type DraftActionState,
} from "@/app/(shell)/intents/new/actions"
import { phaseTone } from "@/lib/phase"
import { useSharedDraft, type Peer } from "./use-shared-draft"

type Level = "Minimal" | "Standard" | "Comprehensive"
const levels: Level[] = ["Minimal", "Standard", "Comprehensive"]
// The sample's limits (slice 45): 50 files, 5 MB each, 25 MB together. The server checks them again.
const MAX_FILES = 50
const MAX_BYTES = 5 * 1024 * 1024
const MAX_TOTAL = 25 * 1024 * 1024
const FORMAT_LABEL = { pdf: "PDF", docx: "Word", xlsx: "Excel" } as const

function sizeLabel(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${(bytes / (1024 * 1024)).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`
}

export type ComposeDraft = {
  id: string
  text: string
  scopeId: string | null
  depth: Level | null
  testStrategy: Level | null
  skipStages: string[]
  /** What Compose shows of each attachment; the text stays on the server. */
  attachments: { name: string; size: number; from?: "pdf" | "docx" | "xlsx" }[]
  cli: string | null
  /** Per-repository base branch and directories (slice 41). */
  repositories: { name: string; baseBranch?: string; directories: string[] }[]
}

/** The space's repository and its branches, for the Repository section (slice 41). */
export type ComposeRepository = { name: string; baseBranch: string; branches: string[]; error?: string }

/** One CLI as Compose offers it (slice 39). */
export type ComposeAgent = { id: string; label: string; model: string; recommended: boolean; unavailable: string | null }

export type ComposeScope = { id: string; name: string; description: string; depth: Level; keywords: string[] }

/** Who else is in a part of the form, as small coloured name tags. */
function Here({ peers, me, field }: { peers: Peer[]; me: number | null; field: string }) {
  const here = peers.filter((peer) => peer.clientId !== me && peer.field === field)
  if (here.length === 0) return null
  return (
    <span className="flex items-center gap-1" aria-label={`Also here: ${here.map((peer) => peer.name).join(", ")}`}>
      {here.map((peer) => (
        <span key={peer.clientId} className="rounded px-1.5 py-0.5 text-[10px] font-medium text-white" style={{ backgroundColor: peer.color }}>
          {peer.name}
        </span>
      ))}
    </span>
  )
}

/**
 * The Compose screen for a draft intent: the prompt, Compose with AI, the scope picker, the stage grid,
 * depth, test strategy, and attachments. With the realtime server, every member edits one shared Yjs
 * document (slice 17) and sees who is where; without it, each change saves on its own. Start snapshots
 * the draft onto a run.
 */
export function ComposeForm(props: {
  draft: ComposeDraft
  scopes: ComposeScope[]
  stages: Record<string, { phaseId: string; stageIds: string[] }[]>
  agents: ComposeAgent[]
  repositories: ComposeRepository[]
  canEdit: boolean
  realtimeUrl: string | null
}) {
  const router = useRouter()
  const shared = useSharedDraft(props.draft.id, props.realtimeUrl)
  const textArea = useRef<HTMLTextAreaElement | null>(null)
  const cursor = useRef<{ start: RelativePosition | null; end: RelativePosition | null }>({ start: null, end: null })
  const seenVersion = useRef<number | null>(null)
  const [text, setText] = useState(props.draft.text)
  const [scopeId, setScopeId] = useState(props.draft.scopeId)
  const [depth, setDepth] = useState<Level | null>(props.draft.depth)
  const [testStrategy, setTestStrategy] = useState<Level | null>(props.draft.testStrategy)
  const [skipStages, setSkipStages] = useState<string[]>(props.draft.skipStages)
  const [attachments, setAttachments] = useState(props.draft.attachments)
  const [cli, setCli] = useState<string | null>(props.draft.cli)
  // Each repository's base branch and directories (slices 41, 42), as text while they are edited.
  const [repoChoices, setRepoChoices] = useState<Record<string, { base: string; dirs: string }>>(() =>
    Object.fromEntries(
      props.repositories.map((repo) => {
        const chosen = props.draft.repositories.find((item) => item.name === repo.name)
        return [repo.name, { base: chosen?.baseBranch ?? "", dirs: (chosen?.directories ?? []).join("\n") }]
      }),
    ),
  )
  const [status, setStatus] = useState<DraftActionState>({})
  const [suggestion, setSuggestion] = useState<DraftActionState["suggestion"]>()
  const [confirmDiscard, setConfirmDiscard] = useState(false)
  const [pending, startTransition] = useTransition()
  const [composing, startComposing] = useTransition()
  const textTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const scope = props.scopes.find((item) => item.id === scopeId) ?? null
  const phases = scopeId ? (props.stages[scopeId] ?? []) : []
  const stageCount = phases.reduce((sum, phase) => sum + phase.stageIds.length, 0)
  const running = stageCount - skipStages.filter((id) => phases.some((phase) => phase.stageIds.includes(id))).length
  const problems = [
    ...(text.trim().length === 0 ? ["Describe the intent."] : []),
    ...(!scopeId ? ["Pick a scope."] : running <= 0 ? ["Leave at least one stage on."] : []),
    ...(!cli ? ["Choose an agent CLI."] : props.agents.find((agent) => agent.id === cli)?.unavailable ? ["The chosen CLI cannot run here; choose another."] : []),
  ]

  const save = (change: Parameters<typeof saveDraftAction>[1]) =>
    startTransition(async () => setStatus(await saveDraftAction(props.draft.id, change)))

  // Shared document → form. A remote edit keeps the local cursor at the same place in the text.
  useEffect(() => {
    if (shared.text === null || shared.text === text) return
    setText(shared.text)
    const area = textArea.current
    if (area && document.activeElement === area) {
      const start = shared.resolve(cursor.current.start)
      const end = shared.resolve(cursor.current.end)
      requestAnimationFrame(() => {
        if (start !== null && end !== null) area.setSelectionRange(start, end)
      })
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shared.text])
  useEffect(() => {
    const fields = shared.fields
    if (!fields) return
    setScopeId(fields.scopeId)
    setDepth(fields.depth as Level | null)
    setTestStrategy(fields.testStrategy as Level | null)
    setSkipStages(fields.skipStages)
    setCli(fields.cli)
    // Another member changed the attachments: load them from the draft.
    if (seenVersion.current !== null && fields.attachmentsVersion !== seenVersion.current) router.refresh()
    seenVersion.current = fields.attachmentsVersion
  }, [shared.fields, router])
  useEffect(() => setAttachments(props.draft.attachments), [props.draft.attachments])

  const remember = () => {
    const area = textArea.current
    if (!area || !shared.live) return
    cursor.current = { start: shared.anchor(area.selectionStart), end: shared.anchor(area.selectionEnd) }
  }

  // The prompt saves a moment after typing stops; every other field saves when it changes.
  useEffect(() => {
    if (shared.live || text === props.draft.text) return
    if (textTimer.current) clearTimeout(textTimer.current)
    textTimer.current = setTimeout(() => save({ text }), 700)
    return () => {
      if (textTimer.current) clearTimeout(textTimer.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text])

  const pickScope = (id: string) => {
    setScopeId(id)
    setSkipStages([])
    if (shared.live) {
      shared.setField("scopeId", id)
      shared.setField("skipStages", [])
    } else save({ scopeId: id, skipStages: [] })
  }

  // As the sample: the person chooses each intent's CLI; the space's recommendation is marked, not chosen.
  const pickCli = (id: string) => {
    setCli(id)
    if (shared.live) shared.setField("cli", id)
    else save({ cli: id as never })
  }

  // Repository choices (slice 41) save with the draft, not the shared document; they apply when the intent starts.
  const saveRepositories = (next: Record<string, { base: string; dirs: string }>) => {
    const chosen = props.repositories.flatMap((repo) => {
      const choice = next[repo.name] ?? { base: "", dirs: "" }
      const dirs = choice.dirs.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
      return choice.base || dirs.length > 0 ? [{ name: repo.name, ...(choice.base ? { baseBranch: choice.base } : {}), directories: dirs }] : []
    })
    save({ repositories: chosen })
  }
  const setRepoChoice = (name: string, change: Partial<{ base: string; dirs: string }>, persist: boolean) => {
    const next = { ...repoChoices, [name]: { ...(repoChoices[name] ?? { base: "", dirs: "" }), ...change } }
    setRepoChoices(next)
    if (persist) saveRepositories(next)
  }

  const toggleStage = (stageId: string) => {
    const next = skipStages.includes(stageId) ? skipStages.filter((id) => id !== stageId) : [...skipStages, stageId]
    setSkipStages(next)
    if (shared.live) shared.setField("skipStages", next)
    else save({ skipStages: next })
  }

  const setLevel = (key: "depth" | "testStrategy", value: Level | null) => {
    if (key === "depth") setDepth(value)
    else setTestStrategy(value)
    if (shared.live) shared.setField(key, value)
    else save({ [key]: value })
  }

  // Tell the other members to reload the attachments; the files themselves stay on the server.
  const announceAttachments = () => {
    if (shared.live) shared.setField("attachmentsVersion", (shared.fields?.attachmentsVersion ?? 0) + 1)
  }

  const [uploading, setUploading] = useState<string | null>(null)

  // One request per file keeps each upload small, and each file gets its own answer.
  const addFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const refused: string[] = []
    let count = attachments.length
    let total = attachments.reduce((sum, item) => sum + item.size, 0)
    let added = 0
    for (const file of Array.from(files)) {
      if (count >= MAX_FILES) {
        refused.push(`Attach at most ${MAX_FILES} files.`)
        break
      }
      if (file.size > MAX_BYTES) {
        refused.push(`${file.name} is larger than 5 MB.`)
        continue
      }
      if (total + file.size > MAX_TOTAL) {
        refused.push(`${file.name} would take the attachments past 25 MB.`)
        continue
      }
      setUploading(file.name)
      const form = new FormData()
      form.append("file", file)
      try {
        const response = await fetch(`/intents/new/${props.draft.id}/attachments`, { method: "POST", body: form })
        const result = (await response.json().catch(() => ({}))) as { added?: string[]; refused?: string[]; error?: string }
        if (result.error) refused.push(result.error)
        refused.push(...(result.refused ?? []))
        if (result.added?.length) {
          added += result.added.length
          count += result.added.length
          total += file.size
        }
      } catch {
        refused.push(`${file.name} could not be uploaded.`)
      }
    }
    setUploading(null)
    setStatus(refused.length > 0 ? { error: refused.join(" ") } : { saved: new Date().toISOString() })
    if (added > 0) {
      announceAttachments()
      router.refresh()
    }
  }

  const removeFile = (name: string) =>
    startTransition(async () => {
      setAttachments((current) => current.filter((item) => item.name !== name))
      const result = await removeAttachmentAction(props.draft.id, name)
      setStatus(result)
      if (!result.error) announceAttachments()
      router.refresh()
    })

  const composeWithAi = () =>
    startComposing(async () => {
      const result = await composeWithAiAction(props.draft.id, text)
      if (result.suggestion) setSuggestion(result.suggestion)
      else setStatus(result)
    })

  const useSuggestion = () => {
    if (!suggestion) return
    setText(suggestion.text)
    setScopeId(suggestion.scopeId)
    setSkipStages([])
    if (shared.live) {
      shared.editText(suggestion.text)
      shared.setField("scopeId", suggestion.scopeId)
      shared.setField("skipStages", [])
    } else save({ text: suggestion.text, scopeId: suggestion.scopeId, skipStages: [] })
    setSuggestion(undefined)
  }

  // The realtime server writes the shared document back to the draft a moment after edits settle;
  // Start writes what this member sees first, so it never starts from a stale row.
  const start = () =>
    startTransition(async () => {
      if (shared.live) {
        const flushed = await saveDraftAction(props.draft.id, { text, scopeId, depth, testStrategy, skipStages })
        if (flushed.error) return setStatus(flushed)
      }
      setStatus(await startDraftAction(props.draft.id))
    })
  const discard = () => startTransition(async () => setStatus(await discardDraftAction(props.draft.id)))

  const disabled = !props.canEdit

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_300px]">
      <div className="space-y-6">
        <section aria-labelledby="intent-heading" className="space-y-2">
          <div className="flex items-center gap-2">
            <h2 id="intent-heading" className="text-sm font-semibold">
              Intent
            </h2>
            <Here peers={shared.peers} me={shared.me} field="intent" />
            <span className="ml-auto text-xs text-muted-foreground" role="status">
              {shared.live ? "Shared · changes sync live" : pending ? "Saving…" : status.saved ? "Saved" : ""}
            </span>
          </div>
          <textarea
            ref={textArea}
            value={text}
            onChange={(event) => {
              setText(event.target.value)
              if (shared.live) shared.editText(event.target.value)
              remember()
            }}
            onSelect={remember}
            onKeyUp={remember}
            onFocus={() => shared.setFocus("intent")}
            disabled={disabled}
            rows={7}
            maxLength={20_000}
            placeholder="What should change, where, and how will you know it is done?"
            className="w-full rounded-md border bg-background p-3 text-sm"
            aria-label="Intent"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={composeWithAi} disabled={disabled || composing || text.trim().length === 0}>
              {composing ? "Composing…" : "✦ Compose with AI"}
            </Button>
            <span className="text-xs text-muted-foreground">Suggests a scope and a clearer statement. You choose whether to use it.</span>
          </div>
          {suggestion ? (
            <div className="rounded-md border border-l-4 border-l-brand bg-brand/5 p-3 text-sm" aria-label="Compose with AI suggestion">
              <div className="flex flex-wrap items-center gap-2">
                <span className="rounded-full bg-brand/15 px-2 py-0.5 text-xs font-semibold text-brand">Suggestion</span>
                <span className="font-medium">{props.scopes.find((item) => item.id === suggestion.scopeId)?.name ?? suggestion.scopeId}</span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">{suggestion.why}</p>
              <p className="mt-2 whitespace-pre-wrap">{suggestion.text}</p>
              <div className="mt-2 flex gap-2">
                <Button type="button" size="sm" onClick={useSuggestion}>
                  Use this
                </Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => setSuggestion(undefined)}>
                  Dismiss
                </Button>
              </div>
            </div>
          ) : null}
        </section>

        <section aria-labelledby="agent-heading" className="space-y-2">
          <div className="flex items-center gap-2">
            <h2 id="agent-heading" className="text-sm font-semibold">
              Agent CLI
            </h2>
            <Here peers={shared.peers} me={shared.me} field="agent" />
          </div>
          <div className="grid gap-2 sm:grid-cols-3" role="radiogroup" aria-label="Agent CLI" onFocus={() => shared.setFocus("agent")}>
            {props.agents.map((agent) => (
              <button
                key={agent.id}
                type="button"
                role="radio"
                aria-checked={agent.id === cli}
                disabled={disabled || agent.unavailable !== null}
                onClick={() => pickCli(agent.id)}
                className={cn(
                  "rounded-md border p-3 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60",
                  agent.id === cli ? "border-brand bg-brand/5 ring-1 ring-brand" : "hover:bg-muted/50",
                )}
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium">{agent.label}</span>
                  {agent.recommended ? <span className="ml-auto rounded bg-brand/15 px-1.5 text-[10px] font-medium text-brand">recommended</span> : null}
                </div>
                <p className="mt-1 font-mono text-[11px] text-muted-foreground">{agent.model}</p>
                {agent.unavailable ? <p className="mt-1 text-xs text-destructive">{agent.unavailable}</p> : null}
              </button>
            ))}
          </div>
        </section>

        <section aria-labelledby="scope-heading" className="space-y-2">
          <div className="flex items-center gap-2">
            <h2 id="scope-heading" className="text-sm font-semibold">
              Scope
            </h2>
            <Here peers={shared.peers} me={shared.me} field="scope" />
          </div>
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3" role="radiogroup" aria-label="Scope" onFocus={() => shared.setFocus("scope")}>
            {props.scopes.map((item) => (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={item.id === scopeId}
                disabled={disabled}
                onClick={() => pickScope(item.id)}
                className={cn(
                  "rounded-md border p-3 text-left text-sm transition-colors",
                  item.id === scopeId ? "border-brand bg-brand/5 ring-1 ring-brand" : "hover:bg-muted/50",
                )}
              >
                <div className="flex items-center gap-2">
                  <span className="font-medium">{item.name}</span>
                  <span className="ml-auto rounded bg-muted px-1.5 text-[10px] text-muted-foreground">{item.depth}</span>
                </div>
                <p className="mt-1 line-clamp-2 text-xs text-muted-foreground">{item.description}</p>
              </button>
            ))}
          </div>
        </section>

        {scope ? (
          <section aria-labelledby="stages-heading" className="space-y-2">
            <div className="flex items-baseline gap-2">
              <h2 id="stages-heading" className="text-sm font-semibold">
                Stages
              </h2>
              <span className="text-xs text-muted-foreground">
                {running} of {stageCount} on. Turn a stage off to skip it for this intent.
              </span>
              <Here peers={shared.peers} me={shared.me} field="stages" />
            </div>
            <div className="flex flex-wrap gap-3" onFocus={() => shared.setFocus("stages")}>
              {phases.map((phase) => {
                const tone = phaseTone(phase.phaseId)
                return (
                  <div key={phase.phaseId} className={cn("min-w-40 flex-1 rounded-md border border-t-4 p-2", tone.top)}>
                    <div className={cn("mb-1.5 text-xs font-semibold capitalize", tone.text)}>{phase.phaseId}</div>
                    <ul className="space-y-1">
                      {phase.stageIds.map((stageId) => {
                        const on = !skipStages.includes(stageId)
                        return (
                          <li key={stageId}>
                            <label className={cn("flex items-center gap-2 rounded px-1.5 py-1 text-xs", on ? "" : "text-muted-foreground line-through")}>
                              <input type="checkbox" checked={on} disabled={disabled} onChange={() => toggleStage(stageId)} />
                              {stageId}
                            </label>
                          </li>
                        )
                      })}
                    </ul>
                  </div>
                )
              })}
            </div>
          </section>
        ) : null}
      </div>

      <aside className="space-y-5">
        {shared.peers.length > 0 ? (
          <section aria-label="On this draft" className="space-y-1.5 rounded-md border p-3">
            <h2 className="text-sm font-semibold">On this draft</h2>
            <ul className="space-y-1 text-xs">
              {shared.peers.map((peer) => (
                <li key={peer.clientId} className="flex items-center gap-2">
                  <span className="size-2 rounded-full" style={{ backgroundColor: peer.color }} aria-hidden />
                  <span className="font-medium">
                    {peer.name}
                    {peer.clientId === shared.me ? " (you)" : ""}
                  </span>
                  <span className="text-muted-foreground">{peer.field ? `in ${peer.field}` : ""}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        <section aria-labelledby="settings-heading" className="space-y-3 rounded-md border p-3" onFocus={() => shared.setFocus("settings")}>
          <div className="flex items-center gap-2">
            <h2 id="settings-heading" className="text-sm font-semibold">
              Settings
            </h2>
            <Here peers={shared.peers} me={shared.me} field="settings" />
          </div>
          <label className="block space-y-1 text-xs">
            <span className="font-medium">Depth</span>
            <select
              value={depth ?? ""}
              disabled={disabled}
              onChange={(event) => setLevel("depth", (event.target.value || null) as Level | null)}
              className="h-8 w-full rounded-md border bg-background px-2"
            >
              <option value="">{scope ? `Scope default (${scope.depth})` : "Scope default"}</option>
              {levels.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1 text-xs">
            <span className="font-medium">Test strategy</span>
            <select
              value={testStrategy ?? ""}
              disabled={disabled}
              onChange={(event) => setLevel("testStrategy", (event.target.value || null) as Level | null)}
              className="h-8 w-full rounded-md border bg-background px-2"
            >
              <option value="">Same as depth</option>
              {levels.map((level) => (
                <option key={level} value={level}>
                  {level}
                </option>
              ))}
            </select>
          </label>
        </section>

        {props.repositories.length > 0 ? (
          <details
            className="rounded-md border p-3"
            open={Object.values(repoChoices).some((choice) => choice.base !== "" || choice.dirs.trim() !== "")}
          >
            <summary className="cursor-pointer text-sm font-semibold">
              {props.repositories.length > 1 ? "Repositories" : "Repository"}: base branch and directories
            </summary>
            <div className="mt-3 space-y-4">
              {props.repositories.map((repo) => {
                const choice = repoChoices[repo.name] ?? { base: "", dirs: "" }
                return (
                  <div key={repo.name} className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1 text-sm">
                      <span className="font-medium">Base branch for {repo.name}</span>
                      <select
                        value={choice.base}
                        disabled={disabled}
                        onChange={(event) => setRepoChoice(repo.name, { base: event.target.value }, true)}
                        className="h-9 w-full rounded-md border bg-background px-2 font-mono text-xs"
                      >
                        <option value="">Default ({repo.baseBranch})</option>
                        {repo.branches
                          .filter((name) => name !== repo.baseBranch && !name.startsWith("aidlc/"))
                          .map((name) => (
                            <option key={name} value={name}>
                              {name}
                            </option>
                          ))}
                      </select>
                      <span className="block text-xs text-muted-foreground">
                        {repo.error ? `Branches could not be read: ${repo.error}` : "The intent branch starts from it, and its pull request targets it."}
                      </span>
                    </label>
                    <label className="space-y-1 text-sm">
                      <span className="font-medium">Directories in {repo.name}</span>
                      <textarea
                        value={choice.dirs}
                        disabled={disabled}
                        rows={3}
                        placeholder={"services/api\nlibs/core"}
                        onChange={(event) => setRepoChoice(repo.name, { dirs: event.target.value }, false)}
                        onBlur={() => saveRepositories(repoChoices)}
                        className="w-full rounded-md border bg-background p-2 font-mono text-xs"
                      />
                      <span className="block text-xs text-muted-foreground">
                        One repo-relative directory per line. Only these are checked out, and agents cannot change files outside them.
                        Empty checks out everything. Fixed when the intent starts.
                      </span>
                    </label>
                  </div>
                )
              })}
            </div>
          </details>
        ) : null}

        <section aria-labelledby="files-heading" className="space-y-2 rounded-md border p-3">
          <h2 id="files-heading" className="text-sm font-semibold">
            Attachments
          </h2>
          <p className="text-xs text-muted-foreground">
            Files the stages read: specs, logs, notes. Text files as they are; PDF, Word and Excel files as their text. Up to {MAX_FILES} files, 5 MB each, 25 MB in all.
          </p>
          {attachments.length > 0 ? (
            <ul className="space-y-1 text-xs">
              {attachments.map((item) => (
                <li key={item.name} className="flex items-center gap-2 rounded bg-muted/50 px-2 py-1">
                  <span className="truncate font-mono">{item.name}</span>
                  <span className="text-muted-foreground">
                    {sizeLabel(item.size)}
                    {item.from ? ` · text from ${FORMAT_LABEL[item.from]}` : ""}
                  </span>
                  <button type="button" disabled={disabled} onClick={() => removeFile(item.name)} className="ml-auto text-muted-foreground hover:text-destructive" aria-label={`Remove ${item.name}`}>
                    ✕
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          <input
            type="file"
            multiple
            disabled={disabled || uploading !== null || attachments.length >= MAX_FILES}
            accept=".md,.txt,.json,.yaml,.yml,.csv,.log,.ts,.js,.py,.sql,.xml,.html,.pdf,.docx,.xlsx,text/*"
            onChange={(event) => {
              void addFiles(event.target.files)
              event.target.value = ""
            }}
            className="block w-full text-xs"
            aria-label="Attach files"
          />
          {uploading ? <p className="text-xs text-muted-foreground">Uploading {uploading}…</p> : null}
        </section>

        <section className="space-y-2">
          {problems.length > 0 ? <p className="text-xs text-muted-foreground">{problems.join(" ")}</p> : null}
          <Button type="button" className="w-full" onClick={start} disabled={disabled || pending || problems.length > 0}>
            Start intent
          </Button>
          {confirmDiscard ? (
            <div className="flex items-center gap-2 text-xs">
              <span className="text-muted-foreground">Discard this draft?</span>
              <Button type="button" size="sm" variant="destructive" onClick={discard} disabled={pending}>
                Discard
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => setConfirmDiscard(false)}>
                Keep
              </Button>
            </div>
          ) : (
            <Button type="button" variant="ghost" size="sm" className="w-full" disabled={disabled} onClick={() => setConfirmDiscard(true)}>
              Discard draft
            </Button>
          )}
          {status.error ? (
            <p className="text-xs font-medium text-destructive" role="alert">
              {status.error}
            </p>
          ) : null}
        </section>
      </aside>
    </div>
  )
}
