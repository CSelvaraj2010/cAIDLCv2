"use client"

import { useActionState, useState, useTransition } from "react"
import { PlusIcon, XIcon } from "lucide-react"
import type { StageFields } from "@caidlc/core"
import { Button } from "@workspace/ui/components/button"
import { Input } from "@workspace/ui/components/input"
import { createBlockAction, saveStageAction, type BlockState } from "@/app/(shell)/tenant/workflows/actions"

function Problem({ state }: { state: BlockState }) {
  if (state.error) {
    return (
      <p role="alert" className="text-xs font-medium text-destructive">
        {state.error}
      </p>
    )
  }
  return state.saved ? (
    <p role="status" className="text-xs text-muted-foreground">
      {state.saved}
    </p>
  ) : null
}

/** Ids picked from a list: chips, and an input that suggests the rest. */
function Picks(props: { label: string; value: string[]; options: string[]; onChange: (next: string[]) => void; hint?: string }) {
  const [text, setText] = useState("")
  const listId = `picks-${props.label.replace(/\W+/g, "-").toLowerCase()}`
  const add = () => {
    const id = text.trim()
    if (!id || props.value.includes(id)) return setText("")
    props.onChange([...props.value, id])
    setText("")
  }
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-xs font-medium">{props.label}</legend>
      <div className="flex flex-wrap gap-1">
        {props.value.length === 0 ? <span className="text-xs text-muted-foreground">None</span> : null}
        {props.value.map((id) => (
          <span key={id} className="inline-flex items-center gap-1 rounded bg-muted px-1.5 py-0.5 font-mono text-[11px]">
            {id}
            <button type="button" aria-label={`Remove ${id}`} onClick={() => props.onChange(props.value.filter((item) => item !== id))}>
              <XIcon className="size-3" />
            </button>
          </span>
        ))}
      </div>
      <div className="flex gap-1">
        <Input
          list={listId}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault()
              add()
            }
          }}
          aria-label={`Add to ${props.label}`}
          placeholder={props.hint ?? "Type or pick an id"}
          className="h-7 font-mono text-xs"
        />
        <datalist id={listId}>
          {props.options
            .filter((option) => !props.value.includes(option))
            .map((option) => (
              <option key={option} value={option} />
            ))}
        </datalist>
        <Button type="button" size="sm" variant="outline" className="h-7" onClick={add}>
          Add
        </Button>
      </div>
    </fieldset>
  )
}

function Select(props: { label: string; value: string; options: string[]; onChange: (value: string) => void; none?: string }) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-medium">{props.label}</span>
      <select value={props.value} onChange={(event) => props.onChange(event.target.value)} className="h-8 rounded-md border bg-background px-2 font-mono text-xs">
        {props.none !== undefined ? <option value="">{props.none}</option> : null}
        {props.options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  )
}

/**
 * The full stage editor (slice 49, as the sample): phase, execution, agents, artifacts produced and consumed,
 * required stages, scopes, sensors, the reviewer, summary confirmation, human validation, and the prompt.
 * Saving writes a new version of the stage; keys it does not manage stay in the front matter as they were.
 */
export function StageEditor(props: {
  id: string
  version: number
  fields: StageFields
  prompt: string
  phases: string[]
  agents: string[]
  artifacts: string[]
  stages: string[]
  scopes: string[]
  sensors: string[]
}) {
  const [fields, setFields] = useState<StageFields>(props.fields)
  const [prompt, setPrompt] = useState(props.prompt)
  const [state, setState] = useState<BlockState>({})
  const [pending, start] = useTransition()
  const set = <K extends keyof StageFields>(key: K, value: StageFields[K]) => setFields((current) => ({ ...current, [key]: value }))
  const phases = props.phases.includes(fields.phase) ? props.phases : [fields.phase, ...props.phases]
  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        start(async () => setState((await saveStageAction({ id: props.id, from: props.version, fields, prompt })) ?? {}))
      }}
    >
      <section aria-label="Basics" className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs sm:col-span-2">
          <span className="font-medium">Name</span>
          <Input value={fields.name} onChange={(event) => set("name", event.target.value)} placeholder={props.id} className="h-8" />
        </label>
        <Select label="Phase" value={fields.phase} options={phases} onChange={(value) => set("phase", value)} />
        <Select label="Execution" value={fields.execution} options={["ALWAYS", "CONDITIONAL"]} onChange={(value) => set("execution", value as StageFields["execution"])} />
        {fields.execution === "CONDITIONAL" ? (
          <label className="flex flex-col gap-1 text-xs sm:col-span-2">
            <span className="font-medium">Condition</span>
            <Input value={fields.condition} onChange={(event) => set("condition", event.target.value)} placeholder="When this stage runs" className="h-8" />
          </label>
        ) : null}
      </section>
      <section aria-label="Agents" className="grid gap-3 sm:grid-cols-2">
        <Select label="Lead agent" value={fields.leadAgent ?? ""} options={props.agents} none="None" onChange={(value) => set("leadAgent", value || null)} />
        <Picks label="Support agents" value={fields.supportAgents} options={props.agents} onChange={(value) => set("supportAgents", value)} />
      </section>
      <section aria-label="Artifacts" className="grid gap-3 sm:grid-cols-2">
        <Picks label="Produces" value={fields.produces} options={props.artifacts} onChange={(value) => set("produces", value)} hint="An artifact id, new or existing" />
        <fieldset className="flex flex-col gap-1">
          <legend className="text-xs font-medium">Consumes</legend>
          {fields.consumes.length === 0 ? <span className="text-xs text-muted-foreground">None</span> : null}
          {fields.consumes.map((item, index) => (
            <div key={`${item.artifact}:${index}`} className="flex items-center gap-2 text-xs">
              <span className="font-mono">{item.artifact}</span>
              <label className="flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={item.required}
                  onChange={(event) => set("consumes", fields.consumes.map((other, at) => (at === index ? { ...other, required: event.target.checked } : other)))}
                />
                required
              </label>
              <button type="button" aria-label={`Remove ${item.artifact}`} onClick={() => set("consumes", fields.consumes.filter((_, at) => at !== index))}>
                <XIcon className="size-3" />
              </button>
            </div>
          ))}
          <Picks
            label="Add consumed artifact"
            value={[]}
            options={props.artifacts.filter((artifact) => !fields.consumes.some((item) => item.artifact === artifact))}
            onChange={(added) => set("consumes", [...fields.consumes, ...added.map((artifact) => ({ artifact, required: false }))])}
          />
        </fieldset>
        <Picks label="Requires stages" value={fields.requiresStage} options={props.stages.filter((stage) => stage !== props.id)} onChange={(value) => set("requiresStage", value)} />
        <Picks label="Scopes" value={fields.scopes} options={props.scopes} onChange={(value) => set("scopes", value)} hint="Scopes a new placement runs in" />
      </section>
      <section aria-label="Verification" className="grid gap-3 sm:grid-cols-2">
        <Picks label="Sensors" value={fields.sensors} options={props.sensors} onChange={(value) => set("sensors", value)} />
        <div className="flex flex-col gap-2">
          <Select label="Reviewer" value={fields.reviewer ?? ""} options={props.agents} none="No reviewer" onChange={(value) => set("reviewer", value || null)} />
          {fields.reviewer ? (
            <div className="grid grid-cols-2 gap-2">
              <Select label="Reviews" value={fields.reviewArtifact ?? ""} options={fields.produces} none="Its output" onChange={(value) => set("reviewArtifact", value || null)} />
              <label className="flex flex-col gap-1 text-xs">
                <span className="font-medium">Max iterations</span>
                <Input
                  type="number"
                  min={1}
                  max={10}
                  value={fields.reviewerMaxIterations ?? ""}
                  onChange={(event) => set("reviewerMaxIterations", event.target.value ? Number(event.target.value) : null)}
                  className="h-8"
                />
              </label>
            </div>
          ) : null}
        </div>
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" checked={fields.humanValidation} onChange={(event) => set("humanValidation", event.target.checked)} className="mt-0.5" />
          <span>
            <span className="font-medium">Human validation</span>
            <span className="block text-muted-foreground">A person approves the stage when its scope has stage approval on. Off, the stage goes on without one.</span>
          </span>
        </label>
        <label className="flex items-start gap-2 text-xs">
          <input type="checkbox" checked={fields.summaryConfirmation} onChange={(event) => set("summaryConfirmation", event.target.checked)} className="mt-0.5" />
          <span>
            <span className="font-medium">Summary confirmation</span>
            <span className="block text-muted-foreground">The stage&apos;s summary goes to a person to confirm when its scope turns summary confirmation on.</span>
          </span>
        </label>
      </section>
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-medium">Prompt</span>
        <textarea
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          rows={16}
          spellCheck={false}
          className="rounded-md border bg-background p-2 font-mono text-xs"
        />
      </label>
      <div className="flex items-center gap-2">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save stage"}
        </Button>
        <Problem state={state} />
      </div>
    </form>
  )
}

/** Creates a block of the library's open type from scratch (slice 49). */
export function NewBlockForm({ type, scopes }: { type: string; scopes: string[] }) {
  const [state, action, pending] = useActionState(createBlockAction, {})
  return (
    <form action={action} className="flex flex-wrap items-end gap-2 rounded-lg border p-3">
      <input type="hidden" name="type" value={type} />
      <input type="hidden" name="scopes" value={scopes.join(",")} />
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-medium">New {type} from scratch</span>
        <Input
          name="id"
          required
          minLength={2}
          maxLength={80}
          pattern="[a-z][a-z0-9]*(-[a-z0-9]+)*"
          title="Lowercase letters, digits and single dashes, starting with a letter"
          placeholder={`my-${type}`}
          className="h-8 w-56 font-mono"
        />
      </label>
      <Button type="submit" size="sm" variant="outline" disabled={pending}>
        <PlusIcon /> {pending ? "Creating…" : `Create ${type}`}
      </Button>
      <Problem state={state} />
    </form>
  )
}
