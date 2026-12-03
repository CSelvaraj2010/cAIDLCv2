"use client"

import Link from "next/link"
import { useRouter } from "next/navigation"
import { useEffect, useMemo, useState, useTransition, type DragEvent } from "react"
import {
  AlertTriangleIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  GitForkIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  XIcon,
} from "lucide-react"
import type { WorkflowPin } from "@caidlc/core"
import { autonomyProfile, workflowInsights, type Insight } from "@caidlc/core/composer-insights"
import { Badge } from "@workspace/ui/components/badge"
import { Button } from "@workspace/ui/components/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@workspace/ui/components/card"
import { Input } from "@workspace/ui/components/input"
import { cn } from "@workspace/ui/lib/utils"
import { saveWorkflowAction } from "@/app/(shell)/tenant/workflows/actions"
import type { EditorDraft, EditorPlacement, EditorStage } from "@/lib/composer"
import { phaseTone } from "@/lib/phase"
import { withQuery } from "@/lib/query"

type Props = {
  workflowId: string
  base: WorkflowPin
  editable: boolean
  initial: EditorDraft
  stages: EditorStage[]
  artifacts: string[]
  rules: string[]
  scopeGating: Record<string, { planApproval: boolean; stageApproval: boolean; summaryConfirmation: boolean }>
  scopeId: string
  query: string
}

/** The default phase skeleton (aidlc-workflows' order); the core barrel is server-side, so it is repeated here. */
const SKELETON = ["initialization", "ideation", "inception", "construction", "operation"] as const

const PHASE_ID = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/

function phaseLabel(phaseId: string, names: Record<string, string>): string {
  return names[phaseId] ?? phaseId.split("-").map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ")
}

/** The skeleton's missing phases, each placed after the nearest skeleton phase before it that the workflow has. */
function withSkeleton(phases: readonly string[]): string[] {
  const next = [...phases]
  SKELETON.forEach((phase, index) => {
    if (next.includes(phase)) return
    const before = SKELETON.slice(0, index).filter((earlier) => next.includes(earlier)).at(-1)
    next.splice(before ? next.indexOf(before) + 1 : 0, 0, phase)
  })
  return next
}

type Draft = Omit<EditorDraft, "placements"> & { placements: Omit<EditorPlacement, "blockOwner" | "blockVersion">[] }

const DRAG_TYPE = "application/x-caidlc-stage"

/** The catalog's rule layers; the core barrel is server-side, so the list is repeated here. */
const ruleLayers = ["org", "team", "project", "phase"] as const

function strip(draft: EditorDraft): Draft {
  return {
    phases: [...draft.phases],
    phaseNames: { ...(draft.phaseNames ?? {}) },
    scopeIds: [...draft.scopeIds],
    ruleRefs: draft.ruleRefs.map((rule) => ({ ...rule })),
    placements: draft.placements.map(({ stageId, phaseId, position, scopes }) => ({ stageId, phaseId, position, scopes: { ...scopes } })),
  }
}

/** Placements of one phase, in order. */
function lane(draft: Draft, phaseId: string) {
  return draft.placements.filter((placement) => placement.phaseId === phaseId).sort((left, right) => left.position - right.position)
}

/** Moves (or inserts) a stage to an index in a phase, then renumbers every lane. */
function place(draft: Draft, stageId: string, phaseId: string, index: number, scopes?: Record<string, "EXECUTE" | "SKIP">): Draft {
  const existing = draft.placements.find((placement) => placement.stageId === stageId)
  const moving = existing ?? { stageId, phaseId, position: 0, scopes: scopes ?? {} }
  const rest = draft.placements.filter((placement) => placement.stageId !== stageId)
  const lanes = new Map(draft.phases.map((phase) => [phase, rest.filter((item) => item.phaseId === phase).sort((left, right) => left.position - right.position)]))
  const target = lanes.get(phaseId) ?? []
  target.splice(Math.max(0, Math.min(index, target.length)), 0, { ...moving, phaseId })
  lanes.set(phaseId, target)
  const placements = draft.phases.flatMap((phase) => (lanes.get(phase) ?? []).map((item, position) => ({ ...item, position })))
  return { ...draft, placements }
}

function storageKey(base: WorkflowPin): string {
  return `caidlc:composer-draft:${base.workflowId}:${base.owner}:${base.version}`
}

function readStored(base: WorkflowPin): Draft | null {
  try {
    const text = window.sessionStorage.getItem(storageKey(base))
    return text ? (JSON.parse(text) as Draft) : null
  } catch {
    return null
  }
}

function writeStored(base: WorkflowPin, draft: Draft | null) {
  try {
    if (draft) window.sessionStorage.setItem(storageKey(base), JSON.stringify(draft))
    else window.sessionStorage.removeItem(storageKey(base))
  } catch {
    // Storage is a convenience: the editor works without it.
  }
}

export function WorkflowEditor(props: Props) {
  const router = useRouter()
  const initial = useMemo(() => strip(props.initial), [props.initial])
  const [draft, setDraft] = useState<Draft>(initial)
  const [scopeId, setScopeId] = useState(props.scopeId)
  const [search, setSearch] = useState("")
  const [note, setNote] = useState("")
  const [message, setMessage] = useState<{ tone: "error" | "info"; text: string; conflict?: boolean } | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const [newRule, setNewRule] = useState<{ layer: string; ruleId: string }>({ layer: "org", ruleId: "" })
  const [renaming, setRenaming] = useState<string | null>(null)
  const [newPhase, setNewPhase] = useState({ id: "", name: "" })
  const [phaseProblem, setPhaseProblem] = useState<string | null>(null)
  const [pending, start] = useTransition()

  // Unsaved edits survive opening a block or reloading the page; they are keyed to the version they start from.
  useEffect(() => {
    if (!props.editable) return
    const stored = readStored(props.base)
    if (stored) setDraft({ ...stored, phaseNames: stored.phaseNames ?? {} })
  }, [props.base, props.editable])

  const dirty = JSON.stringify(draft) !== JSON.stringify(initial)
  useEffect(() => {
    if (props.editable) writeStored(props.base, dirty ? draft : null)
  }, [draft, dirty, props.base, props.editable])

  const update = (next: (current: Draft) => Draft) => {
    if (!props.editable) return
    setMessage(null)
    setDraft((current) => next(current))
  }

  const byStage = useMemo(() => new Map(props.stages.map((stage) => [stage.id, stage])), [props.stages])
  const pinned = useMemo(() => new Map(props.initial.placements.map((placement) => [placement.stageId, placement])), [props.initial])
  const insights = useMemo(
    () =>
      workflowInsights({
        phases: draft.phases,
        placements: draft.placements,
        scopeIds: draft.scopeIds,
        stages: Object.fromEntries(props.stages.map((stage) => [stage.id, stage.deps])),
        artifacts: props.artifacts,
      }),
    [draft, props.stages, props.artifacts],
  )
  const flagged = useMemo(() => {
    const map = new Map<string, Insight[]>()
    for (const insight of insights) for (const stageId of insight.stageIds) map.set(stageId, [...(map.get(stageId) ?? []), insight])
    return map
  }, [insights])

  const placed = new Set(draft.placements.map((placement) => placement.stageId))
  const palette = props.stages
    .filter((stage) => !placed.has(stage.id))
    .filter((stage) => {
      const term = search.trim().toLowerCase()
      return !term || stage.id.includes(term) || stage.name.toLowerCase().includes(term)
    })

  // Phase lanes (slice 50, as the sample): add, rename, reorder and remove phases, or apply the default skeleton.
  const names = draft.phaseNames ?? {}
  const movePhase = (phaseId: string, by: -1 | 1) =>
    update((current) => {
      const phases = [...current.phases]
      const at = phases.indexOf(phaseId)
      const to = at + by
      if (at < 0 || to < 0 || to >= phases.length) return current
      phases.splice(at, 1)
      phases.splice(to, 0, phaseId)
      return { ...current, phases }
    })
  const renamePhase = (phaseId: string, name: string) =>
    update((current) => {
      const phaseNames = { ...(current.phaseNames ?? {}) }
      if (name.trim()) phaseNames[phaseId] = name.trim().slice(0, 60)
      else delete phaseNames[phaseId]
      return { ...current, phaseNames }
    })
  const removePhase = (phaseId: string) =>
    update((current) => {
      if (current.placements.some((placement) => placement.phaseId === phaseId) || current.phases.length === 1) return current
      const phaseNames = { ...(current.phaseNames ?? {}) }
      delete phaseNames[phaseId]
      return { ...current, phases: current.phases.filter((phase) => phase !== phaseId), phaseNames }
    })
  const addPhase = () => {
    const id = newPhase.id.trim()
    if (!PHASE_ID.test(id) || id.length > 40) return setPhaseProblem("Use lowercase letters, digits and single dashes, starting with a letter.")
    if (draft.phases.includes(id)) return setPhaseProblem(`The workflow already has phase ${id}.`)
    if (draft.phases.length >= 20) return setPhaseProblem("A workflow has at most 20 phases.")
    setPhaseProblem(null)
    update((current) => ({
      ...current,
      phases: [...current.phases, id],
      phaseNames: newPhase.name.trim() ? { ...(current.phaseNames ?? {}), [id]: newPhase.name.trim().slice(0, 60) } : current.phaseNames,
    }))
    setNewPhase({ id: "", name: "" })
  }
  const profile = useMemo(
    () =>
      autonomyProfile({
        phases: draft.phases,
        placements: draft.placements,
        scopeId,
        scope: props.scopeGating[scopeId] ?? { planApproval: false, stageApproval: true, summaryConfirmation: false },
        stages: Object.fromEntries(props.stages.map((stage) => [stage.id, stage.gating])),
      }),
    [draft, scopeId, props.scopeGating, props.stages],
  )

  const scopesFor = (stageId: string): Record<string, "EXECUTE" | "SKIP"> => {
    const declared = new Set(byStage.get(stageId)?.declaredScopes ?? [])
    return Object.fromEntries(draft.scopeIds.map((scope) => [scope, declared.has(scope) ? "EXECUTE" : "SKIP"]))
  }

  const add = (stageId: string, phaseId?: string, index?: number) => {
    const stage = byStage.get(stageId)
    const phase = phaseId ?? (stage?.declaredPhase && draft.phases.includes(stage.declaredPhase) ? stage.declaredPhase : draft.phases.at(-1))
    if (!phase) return
    update((current) => place(current, stageId, phase, index ?? lane(current, phase).length, scopesFor(stageId)))
  }

  const onDrop = (event: DragEvent, phaseId: string, index: number) => {
    event.preventDefault()
    setDropTarget(null)
    const stageId = event.dataTransfer.getData(DRAG_TYPE)
    if (!stageId) return
    if (placed.has(stageId)) {
      update((current) => {
        const from = lane(current, phaseId).findIndex((item) => item.stageId === stageId)
        // Dropping below its own slot in the same lane: the removal shifts the target up by one.
        return place(current, stageId, phaseId, from >= 0 && from < index ? index - 1 : index)
      })
    } else {
      add(stageId, phaseId, index)
    }
  }

  const allow = (event: DragEvent, target: string) => {
    if (!props.editable) return
    event.preventDefault()
    event.dataTransfer.dropEffect = "move"
    if (dropTarget !== target) setDropTarget(target)
  }

  const toggle = (stageId: string, scope: string) =>
    update((current) => ({
      ...current,
      placements: current.placements.map((placement) =>
        placement.stageId === stageId
          ? { ...placement, scopes: { ...placement.scopes, [scope]: placement.scopes[scope] === "EXECUTE" ? "SKIP" : "EXECUTE" } }
          : placement,
      ),
    }))

  const save = () =>
    start(async () => {
      const result = await saveWorkflowAction({
        workflowId: props.workflowId,
        parent: props.base,
        phases: draft.phases,
        phaseNames: draft.phaseNames ?? {},
        placements: draft.placements,
        scopeIds: draft.scopeIds,
        ruleRefs: draft.ruleRefs,
        ...(note.trim() ? { note: note.trim() } : {}),
      })
      if (result.ok) {
        writeStored(props.base, null)
        setNote("")
        setMessage({ tone: "info", text: `Saved default version ${result.pin.version}.` })
        router.push(withQuery(props.query, { at: null }))
        router.refresh()
      } else {
        setMessage({ tone: "error", text: result.error, conflict: result.conflict })
      }
    })

  const reset = () => {
    writeStored(props.base, null)
    setDraft(initial)
    setMessage(null)
  }

  const reload = () => {
    writeStored(props.base, null)
    setMessage(null)
    router.push(withQuery(props.query, { at: null }))
    router.refresh()
  }

  const openHref = (stageId: string) => {
    const stage = byStage.get(stageId)
    return withQuery(props.query, {
      type: "stage",
      id: stageId,
      owner: stage?.owner && stage.owner !== "SYSTEM" ? "fork" : "SYSTEM",
      version: stage ? String(stage.version) : null,
    })
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted-foreground">Scope</span>
          <select
            value={scopeId}
            onChange={(event) => setScopeId(event.target.value)}
            className="h-8 rounded-md border bg-background px-2 text-sm"
            aria-label="Scope shown on the lanes"
          >
            {draft.scopeIds.map((scope) => (
              <option key={scope} value={scope}>
                {scope}
              </option>
            ))}
          </select>
        </label>
        <span className="text-xs text-muted-foreground">
          {draft.placements.filter((placement) => placement.scopes[scopeId] === "EXECUTE").length} execute,{" "}
          {draft.placements.filter((placement) => placement.scopes[scopeId] !== "EXECUTE").length} skip in {scopeId}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {props.editable ? (
            <>
              {dirty ? <Badge variant="secondary">Unsaved changes</Badge> : null}
              <Input
                value={note}
                onChange={(event) => setNote(event.target.value)}
                placeholder="Note for this version (optional)"
                maxLength={500}
                className="h-8 w-60"
                aria-label="Version note"
              />
              <Button variant="outline" size="sm" onClick={reset} disabled={!dirty || pending}>
                Discard
              </Button>
              <Button size="sm" onClick={save} disabled={!dirty || pending}>
                {pending ? "Saving…" : "Save version"}
              </Button>
            </>
          ) : (
            <Badge variant="outline">
              <LockIcon /> Read only
            </Badge>
          )}
        </div>
      </div>
      {message ? (
        <p
          role={message.tone === "error" ? "alert" : "status"}
          className={cn("rounded-md border px-3 py-2 text-sm", message.tone === "error" ? "border-destructive/40 text-destructive" : "text-muted-foreground")}
        >
          {message.text}{" "}
          {message.conflict ? (
            <Button variant="link" size="sm" className="h-auto p-0" onClick={reload}>
              Reload the latest version
            </Button>
          ) : null}
        </p>
      ) : null}

      <div className="flex gap-3 overflow-x-auto pb-2" aria-label="Phase lanes">
        {draft.phases.map((phaseId) => {
          const items = lane(draft, phaseId)
          const tone = phaseTone(phaseId)
          return (
            <section
              key={phaseId}
              aria-label={`${phaseId} phase`}
              className={cn("flex w-64 shrink-0 flex-col gap-2 rounded-lg border border-t-4 bg-muted/30 p-2", tone.top)}
              onDragOver={(event) => allow(event, `${phaseId}:end`)}
              onDragLeave={() => setDropTarget(null)}
              onDrop={(event) => onDrop(event, phaseId, items.length)}
            >
              <header className="flex flex-col gap-1 px-1">
                <div className="flex items-center justify-between gap-1">
                  {renaming === phaseId ? (
                    <Input
                      autoFocus
                      defaultValue={names[phaseId] ?? ""}
                      placeholder={phaseLabel(phaseId, {})}
                      maxLength={60}
                      aria-label={`Name of phase ${phaseId}`}
                      className="h-7 text-sm"
                      onBlur={(event) => {
                        renamePhase(phaseId, event.target.value)
                        setRenaming(null)
                      }}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") {
                          renamePhase(phaseId, event.currentTarget.value)
                          setRenaming(null)
                        }
                        if (event.key === "Escape") setRenaming(null)
                      }}
                    />
                  ) : (
                    <h3 className={cn("flex min-w-0 items-center gap-2 text-sm font-medium", tone.text)} title={phaseId}>
                      <span className={cn("size-2 shrink-0 rounded-full", tone.dot)} aria-hidden />
                      <span className="truncate">{phaseLabel(phaseId, names)}</span>
                    </h3>
                  )}
                  <span className="text-xs text-muted-foreground">{items.length}</span>
                </div>
                {props.editable ? (
                  <div className="flex items-center gap-0.5" aria-label={`Phase ${phaseId}`}>
                    <Button variant="ghost" size="icon-xs" aria-label={`Rename phase ${phaseId}`} onClick={() => setRenaming(phaseId)}>
                      <PencilIcon />
                    </Button>
                    <Button variant="ghost" size="icon-xs" aria-label={`Move phase ${phaseId} earlier`} disabled={draft.phases.indexOf(phaseId) === 0} onClick={() => movePhase(phaseId, -1)}>
                      <ChevronLeftIcon />
                    </Button>
                    <Button variant="ghost" size="icon-xs" aria-label={`Move phase ${phaseId} later`} disabled={draft.phases.indexOf(phaseId) === draft.phases.length - 1} onClick={() => movePhase(phaseId, 1)}>
                      <ChevronRightIcon />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      aria-label={`Remove phase ${phaseId}`}
                      title={items.length > 0 ? "Move or remove its stages first" : draft.phases.length === 1 ? "A workflow keeps at least one phase" : "Remove this phase"}
                      disabled={items.length > 0 || draft.phases.length === 1}
                      onClick={() => removePhase(phaseId)}
                    >
                      <XIcon />
                    </Button>
                    {names[phaseId] ? <span className="ml-auto font-mono text-[10px] text-muted-foreground">{phaseId}</span> : null}
                  </div>
                ) : null}
              </header>
              {items.map((placement, index) => {
                const stage = byStage.get(placement.stageId)
                const was = pinned.get(placement.stageId)
                const runs = draft.scopeIds.some((scope) => placement.scopes[scope] === "EXECUTE")
                const membership = placement.scopes[scopeId] === "EXECUTE" ? "EXECUTE" : "SKIP"
                const warnings = flagged.get(placement.stageId) ?? []
                const phaseIndex = draft.phases.indexOf(phaseId)
                return (
                  <article
                    key={placement.stageId}
                    draggable={props.editable}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(DRAG_TYPE, placement.stageId)
                      event.dataTransfer.effectAllowed = "move"
                    }}
                    onDragOver={(event) => {
                      event.stopPropagation()
                      allow(event, `${phaseId}:${index}`)
                    }}
                    onDrop={(event) => {
                      event.stopPropagation()
                      onDrop(event, phaseId, index)
                    }}
                    className={cn(
                      "flex flex-col gap-1.5 rounded-md border bg-background p-2 text-sm shadow-xs",
                      props.editable && "cursor-grab active:cursor-grabbing",
                      dropTarget === `${phaseId}:${index}` && "border-t-2 border-t-primary",
                      warnings.length > 0 && "border-amber-500/60",
                    )}
                  >
                    <div className="flex items-start justify-between gap-1">
                      <Link href={openHref(placement.stageId)} className="min-w-0 truncate font-medium underline-offset-4 hover:underline">
                        {placement.stageId}
                      </Link>
                      {props.editable ? (
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label={`Remove ${placement.stageId}`}
                          onClick={() => update((current) => ({ ...current, placements: current.placements.filter((item) => item.stageId !== placement.stageId) }))}
                        >
                          <XIcon />
                        </Button>
                      ) : null}
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={!props.editable}
                        onClick={() => toggle(placement.stageId, scopeId)}
                        aria-label={`${placement.stageId} in ${scopeId}: ${membership}. Toggle.`}
                        className={cn(
                          "rounded px-1.5 py-0.5 font-mono text-[11px]",
                          membership === "EXECUTE" ? "bg-primary text-primary-foreground" : "border text-muted-foreground",
                        )}
                      >
                        {membership}
                      </button>
                      {stage && stage.owner !== "SYSTEM" ? (
                        <Badge variant="secondary" className="gap-1">
                          <GitForkIcon /> fork v{stage.version}
                        </Badge>
                      ) : (
                        <Badge variant="outline" className="gap-1">
                          <LockIcon /> SYSTEM
                        </Badge>
                      )}
                      {was && stage && (was.blockOwner !== stage.owner || was.blockVersion !== stage.version) ? (
                        <span className="text-[11px] text-muted-foreground" title="A save pins the newer head">
                          was {was.blockOwner === "SYSTEM" ? "SYSTEM" : "fork"} v{was.blockVersion}
                        </span>
                      ) : null}
                    </div>
                    {!runs ? (
                      <p className="flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                        <AlertTriangleIcon className="size-3" /> No scope — never runs
                      </p>
                    ) : null}
                    {warnings
                      .filter((warning) => warning.kind !== "no-scope")
                      .map((warning) => (
                        <p key={warning.message} className="text-xs text-amber-600 dark:text-amber-400">
                          {warning.message}
                        </p>
                      ))}
                    {props.editable ? (
                      <div className="flex gap-0.5" aria-label={`Move ${placement.stageId}`}>
                        <Button variant="ghost" size="icon-xs" aria-label="Move to the previous phase" disabled={phaseIndex === 0}
                          onClick={() => update((current) => place(current, placement.stageId, current.phases[phaseIndex - 1] as string, lane(current, current.phases[phaseIndex - 1] as string).length))}>
                          <ChevronLeftIcon />
                        </Button>
                        <Button variant="ghost" size="icon-xs" aria-label="Move up" disabled={index === 0}
                          onClick={() => update((current) => place(current, placement.stageId, phaseId, index - 1))}>
                          <ChevronUpIcon />
                        </Button>
                        <Button variant="ghost" size="icon-xs" aria-label="Move down" disabled={index === items.length - 1}
                          onClick={() => update((current) => place(current, placement.stageId, phaseId, index + 1))}>
                          <ChevronDownIcon />
                        </Button>
                        <Button variant="ghost" size="icon-xs" aria-label="Move to the next phase" disabled={phaseIndex === draft.phases.length - 1}
                          onClick={() => update((current) => place(current, placement.stageId, current.phases[phaseIndex + 1] as string, 0))}>
                          <ChevronRightIcon />
                        </Button>
                      </div>
                    ) : null}
                  </article>
                )
              })}
              <div
                className={cn(
                  "min-h-8 rounded-md border border-dashed text-center text-xs leading-8 text-muted-foreground",
                  dropTarget === `${phaseId}:end` ? "border-primary" : "border-transparent",
                )}
              >
                {props.editable ? "Drop a stage here" : ""}
              </div>
            </section>
          )
        })}
      </div>

      {props.editable ? (
        <form
          className="flex flex-wrap items-end gap-2 rounded-lg border p-3"
          aria-label="Phases"
          onSubmit={(event) => {
            event.preventDefault()
            addPhase()
          }}
        >
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium">New phase id</span>
            <Input value={newPhase.id} onChange={(event) => setNewPhase({ ...newPhase, id: event.target.value })} placeholder="security-review" className="h-8 w-44 font-mono" maxLength={40} />
          </label>
          <label className="flex flex-col gap-1 text-xs">
            <span className="font-medium">Name (optional)</span>
            <Input value={newPhase.name} onChange={(event) => setNewPhase({ ...newPhase, name: event.target.value })} placeholder="Security review" className="h-8 w-48" maxLength={60} />
          </label>
          <Button type="submit" variant="outline" size="sm" disabled={!newPhase.id.trim()}>
            <PlusIcon /> Add phase
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={SKELETON.every((phase) => draft.phases.includes(phase))}
            onClick={() => update((current) => ({ ...current, phases: withSkeleton(current.phases) }))}
          >
            Apply the default phase skeleton
          </Button>
          {phaseProblem ? (
            <p role="alert" className="text-xs font-medium text-destructive">
              {phaseProblem}
            </p>
          ) : null}
        </form>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Insights</CardTitle>
            <CardDescription>Warnings only. A save goes through with them.</CardDescription>
          </CardHeader>
          <CardContent>
            {insights.length === 0 ? (
              <p className="text-sm text-muted-foreground">No stage in no scope, no orphaned artifact, nothing out of order, no cycle.</p>
            ) : (
              <ul className="flex max-h-72 flex-col gap-1.5 overflow-y-auto text-sm">
                {insights.map((insight) => (
                  <li key={`${insight.kind}:${insight.message}`} className="flex items-start gap-2">
                    <Badge variant="outline" className="shrink-0 font-mono text-[10px]">
                      {insight.kind}
                    </Badge>
                    <span>{insight.message}</span>
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Palette</CardTitle>
            <CardDescription>Stages not on the workflow. Drag one to a lane, or add it to its own phase.</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <label className="relative">
              <SearchIcon className="pointer-events-none absolute top-2 left-2 size-4 text-muted-foreground" aria-hidden />
              <Input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Search stages" className="h-8 pl-8" aria-label="Search stages" />
            </label>
            {palette.length === 0 ? (
              <p className="text-sm text-muted-foreground">{search ? "No stage matches." : "Every stage is on the workflow."}</p>
            ) : (
              <ul className="flex max-h-60 flex-col gap-1 overflow-y-auto">
                {palette.map((stage) => (
                  <li
                    key={stage.id}
                    draggable={props.editable}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(DRAG_TYPE, stage.id)
                      event.dataTransfer.effectAllowed = "copy"
                    }}
                    className={cn("flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-sm", props.editable && "cursor-grab")}
                  >
                    <span className="min-w-0 truncate">
                      <span className="font-medium">{stage.id}</span>{" "}
                      <span className="text-xs text-muted-foreground">{stage.declaredPhase ?? "no phase"}</span>
                    </span>
                    {props.editable ? (
                      <Button variant="ghost" size="xs" onClick={() => add(stage.id)} aria-label={`Add ${stage.id}`}>
                        <PlusIcon /> Add
                      </Button>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Autonomy profile</CardTitle>
          <CardDescription>
            Who checks each stage {scopeId} runs: a person (an approval or a summary to confirm), a reviewer agent, or only
            sensors. Plan approval is {profile.planApproval ? "on" : "off"} for {scopeId}.
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2 text-xs" aria-label="Autonomy roll-up">
            <Badge variant="outline">{profile.counts.person} person-gated</Badge>
            <Badge variant="outline">{profile.counts.agent} agent-reviewed</Badge>
            <Badge variant="outline">{profile.counts.autonomous} autonomous</Badge>
          </div>
          {profile.rows.length === 0 ? (
            <p className="text-sm text-muted-foreground">{scopeId} runs no stage on this workflow.</p>
          ) : (
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th className="p-1 font-medium">Stage</th>
                  <th className="p-1 font-medium">Checked by</th>
                  <th className="p-1 font-medium">Person</th>
                  <th className="p-1 font-medium">Reviewer</th>
                  <th className="p-1 font-medium">Sensors</th>
                </tr>
              </thead>
              <tbody>
                {profile.rows.map((row) => (
                  <tr key={row.stageId} className="border-t">
                    <td className="p-1 whitespace-nowrap">
                      <span className={cn("mr-1.5 inline-block size-2 rounded-full", phaseTone(row.phaseId).dot)} aria-hidden />
                      {row.stageId}
                    </td>
                    <td className="p-1">
                      <span
                        className={cn(
                          "rounded px-1.5 py-0.5 font-medium",
                          row.level === "person" ? "bg-gate/30" : row.level === "agent" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground",
                        )}
                      >
                        {row.level === "person" ? "Person" : row.level === "agent" ? "Agent" : "Autonomous"}
                      </span>
                    </td>
                    <td className="p-1 text-muted-foreground">{row.gates.join(", ") || "—"}</td>
                    <td className="p-1 font-mono text-muted-foreground">{row.reviewer ?? "—"}</td>
                    <td className="p-1 text-muted-foreground">{row.sensors || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Scope map</CardTitle>
          <CardDescription>EXECUTE or SKIP for every stage and scope. Select a cell to switch it.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                <th className="sticky left-0 bg-card p-1 text-left font-medium">Stage</th>
                {draft.scopeIds.map((scope) => (
                  <th key={scope} className={cn("p-1 font-mono font-normal", scope === scopeId && "text-primary")}>
                    {scope}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {draft.phases.flatMap((phaseId) =>
                lane(draft, phaseId).map((placement) => (
                  <tr key={placement.stageId} className="border-t">
                    <td className="sticky left-0 bg-card p-1 whitespace-nowrap">
                      <span className={cn("mr-1.5 inline-block size-2 rounded-full", phaseTone(phaseId).dot)} aria-hidden />
                      {placement.stageId}
                    </td>
                    {draft.scopeIds.map((scope) => {
                      const on = placement.scopes[scope] === "EXECUTE"
                      return (
                        <td key={scope} className="p-0.5 text-center">
                          <button
                            type="button"
                            disabled={!props.editable}
                            onClick={() => toggle(placement.stageId, scope)}
                            aria-label={`${placement.stageId} in ${scope}: ${on ? "EXECUTE" : "SKIP"}`}
                            aria-pressed={on}
                            className={cn("w-full rounded px-1 py-0.5 font-mono", on ? "bg-primary/15 text-primary" : "text-muted-foreground/60")}
                          >
                            {on ? "E" : "S"}
                          </button>
                        </td>
                      )
                    })}
                  </tr>
                )),
              )}
            </tbody>
          </table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Rule refs</CardTitle>
          <CardDescription>Rules every stage reads, by layer. A phase rule applies to its phase only.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-1.5">
            {draft.ruleRefs.length === 0 ? <p className="text-sm text-muted-foreground">No rules.</p> : null}
            {draft.ruleRefs.map((rule) => (
              <Badge key={`${rule.layer}:${rule.ruleId}`} variant="outline" className="gap-1">
                <span className="text-muted-foreground">{rule.layer}</span> {rule.ruleId}
                {props.editable ? (
                  <button
                    type="button"
                    aria-label={`Remove ${rule.ruleId} from ${rule.layer}`}
                    onClick={() => update((current) => ({ ...current, ruleRefs: current.ruleRefs.filter((item) => !(item.layer === rule.layer && item.ruleId === rule.ruleId)) }))}
                  >
                    <XIcon className="size-3" />
                  </button>
                ) : null}
              </Badge>
            ))}
          </div>
          {props.editable ? (
            <form
              className="flex flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault()
                if (!newRule.ruleId) return
                if (draft.ruleRefs.some((item) => item.layer === newRule.layer && item.ruleId === newRule.ruleId)) return
                update((current) => ({ ...current, ruleRefs: [...current.ruleRefs, { ...newRule }] }))
                setNewRule({ ...newRule, ruleId: "" })
              }}
            >
              <select value={newRule.layer} onChange={(event) => setNewRule({ ...newRule, layer: event.target.value })} className="h-8 rounded-md border bg-background px-2 text-sm" aria-label="Rule layer">
                {ruleLayers.map((layer) => (
                  <option key={layer} value={layer}>
                    {layer}
                  </option>
                ))}
              </select>
              <select value={newRule.ruleId} onChange={(event) => setNewRule({ ...newRule, ruleId: event.target.value })} className="h-8 max-w-72 rounded-md border bg-background px-2 text-sm" aria-label="Rule">
                <option value="">Choose a rule</option>
                {props.rules.map((rule) => (
                  <option key={rule} value={rule}>
                    {rule}
                  </option>
                ))}
              </select>
              <Button type="submit" variant="outline" size="sm" disabled={!newRule.ruleId}>
                <PlusIcon /> Add rule
              </Button>
            </form>
          ) : null}
        </CardContent>
      </Card>
    </div>
  )
}
