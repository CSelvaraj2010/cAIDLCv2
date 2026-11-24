"use client"

import { useActionState, useState, useTransition } from "react"
import { GitForkIcon, RotateCcwIcon } from "lucide-react"
import { Button } from "@workspace/ui/components/button"
import { forkBlockAction, revertBlockAction, saveBlockAction, type BlockState } from "@/app/(shell)/platform/workflows/actions"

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

/** SYSTEM blocks stay read-only: a platform admin forks one to change it. */
export function ForkButton({ type, id }: { type: string; id: string }) {
  const [state, setState] = useState<BlockState>({})
  const [pending, start] = useTransition()
  return (
    <div className="flex flex-col gap-1">
      <Button size="sm" variant="outline" disabled={pending} onClick={() => start(async () => setState((await forkBlockAction(type, id)) ?? {}))}>
        <GitForkIcon /> {pending ? "Forking…" : "Fork to edit"}
      </Button>
      <Problem state={state} />
    </div>
  )
}

/** Edits the fork's head. Each save writes a new block version; the edit names the version it started from. */
export function ForkEditor(props: { type: string; id: string; version: number; text: string; canRevert: boolean }) {
  const [state, action, pending] = useActionState(saveBlockAction, {})
  const [text, setText] = useState(props.text)
  const [revertState, setRevertState] = useState<BlockState>({})
  const [reverting, start] = useTransition()
  const changed = text !== props.text
  return (
    <form action={action} className="flex flex-col gap-2">
      <input type="hidden" name="type" value={props.type} />
      <input type="hidden" name="id" value={props.id} />
      <input type="hidden" name="from" value={props.version} />
      <textarea
        name="body"
        value={text}
        onChange={(event) => setText(event.target.value)}
        spellCheck={false}
        aria-label={`${props.id} body`}
        className="h-96 w-full resize-y rounded-lg border bg-background p-3 font-mono text-xs"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" size="sm" disabled={pending || !changed}>
          {pending ? "Saving…" : `Save as version ${props.version + 1}`}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={pending || !changed} onClick={() => setText(props.text)}>
          Discard
        </Button>
        {props.canRevert ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={pending || reverting}
            onClick={() => start(async () => setRevertState((await revertBlockAction(props.type, props.id)) ?? {}))}
          >
            <RotateCcwIcon /> {reverting ? "Reverting…" : "Revert to SYSTEM"}
          </Button>
        ) : null}
      </div>
      <Problem state={state} />
      <Problem state={revertState} />
    </form>
  )
}
