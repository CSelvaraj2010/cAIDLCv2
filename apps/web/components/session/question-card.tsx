"use client"

import { useActionState, useState } from "react"
import { Button } from "@workspace/ui/components/button"
import { cn } from "@workspace/ui/lib/utils"
import { answerQuestionsAction, type GateFormState } from "@/app/(shell)/intents/[runId]/actions"

type Question = { questionId: string; text: string; choices: string[]; recommended: string | null; why: string | null }
type Mode = "guide" | "file" | "chat"

const modes: { id: Mode; label: string; hint: string }[] = [
  { id: "guide", label: "Guide me", hint: "One question at a time, with the agent's choices." },
  { id: "file", label: "Edit file", hint: "Every question in one document; fill in the [Answer]: lines." },
  { id: "chat", label: "Chat", hint: "Reply in your own words; the agent reads it as a message." },
]

/**
 * A stage's questions while it is parked (upstream's question flow: Guide me, Edit file, Chat).
 * The answer resumes the same agent conversation in a fresh sandbox.
 */
export function QuestionCard(props: {
  runId: string
  stageId?: string
  round: number
  maxRounds: number
  questions: Question[]
  fileText: string
  canAnswer: boolean
}) {
  const [state, action, pending] = useActionState<GateFormState, FormData>(answerQuestionsAction.bind(null, props.runId), {})
  const [mode, setMode] = useState<Mode>("guide")
  const [index, setIndex] = useState(0)
  const [picked, setPicked] = useState<Record<string, string>>({})
  const count = props.questions.length
  const last = index >= count - 1

  return (
    <section
      id="gate"
      aria-label="Questions from the agent"
      className="rounded-md border border-l-4 border-gate/50 border-l-gate bg-gate/10 p-4 text-sm"
    >
      <header className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1 rounded-full bg-gate px-2 py-0.5 text-xs font-semibold text-gate-foreground">
          <span aria-hidden>?</span> {count === 1 ? "1 question" : `${count} questions`}
        </span>
        {props.stageId ? <span className="font-medium">{props.stageId}</span> : null}
        <span className="ml-auto text-xs text-muted-foreground">
          Round {props.round} of {props.maxRounds}
        </span>
      </header>
      <p className="mt-2 text-muted-foreground">
        The agent paused to ask. Your answer resumes the same conversation; a question you leave blank takes its recommendation.
      </p>

      {!props.canAnswer ? (
        <ol className="mt-3 list-decimal space-y-1 pl-5">
          {props.questions.map((question) => (
            <li key={question.questionId}>{question.text}</li>
          ))}
          <p className="text-xs text-muted-foreground">Your role in this space can read these questions but not answer them.</p>
        </ol>
      ) : state.answered ? (
        <p className="mt-3 text-xs font-medium" role="status">
          Answered. The stage is resuming…
        </p>
      ) : (
        <form action={action} className="mt-3 space-y-3">
          <input type="hidden" name="mode" value={mode} />
          <div role="tablist" aria-label="How to answer" className="flex gap-1 rounded-md bg-background/60 p-1">
            {modes.map((item) => (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={mode === item.id}
                title={item.hint}
                onClick={() => setMode(item.id)}
                className={cn(
                  "flex-1 rounded px-2 py-1 text-xs font-medium",
                  mode === item.id ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {item.label}
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">{modes.find((item) => item.id === mode)?.hint}</p>

          {/* Guide me: every question stays in the form; only the current one shows. */}
          <div className={cn(mode !== "guide" && "hidden")}>
            {props.questions.map((question, position) => (
              <fieldset key={question.questionId} className={cn("space-y-2", position !== index && "hidden")}>
                <legend className="text-xs text-muted-foreground">
                  {question.questionId} · {position + 1} of {count}
                </legend>
                <p className="font-medium">{question.text}</p>
                {question.why ? <p className="text-xs text-muted-foreground">Why it matters: {question.why}</p> : null}
                {question.choices.map((choice) => (
                  <label key={choice} className="flex items-start gap-2 rounded border bg-background px-2 py-1.5">
                    <input
                      type="radio"
                      name={`answer:${question.questionId}`}
                      value={choice}
                      checked={picked[question.questionId] === choice}
                      onChange={() => setPicked({ ...picked, [question.questionId]: choice })}
                      className="mt-0.5"
                    />
                    <span>
                      {choice}
                      {choice === question.recommended ? (
                        <span className="ml-1.5 rounded bg-brand/15 px-1 text-[10px] font-semibold text-brand">recommended</span>
                      ) : null}
                    </span>
                  </label>
                ))}
                <input
                  name={`other:${question.questionId}`}
                  placeholder={question.choices.length > 0 ? "Or answer in your own words" : "Your answer"}
                  className="w-full rounded-md border bg-background px-2 py-1.5"
                  maxLength={4000}
                />
                {question.recommended && !question.choices.includes(question.recommended) ? (
                  <p className="text-xs text-muted-foreground">Recommended: {question.recommended}</p>
                ) : null}
              </fieldset>
            ))}
          </div>

          {mode === "file" ? (
            <textarea
              name="file"
              defaultValue={props.fileText}
              rows={Math.min(24, props.fileText.split("\n").length + 2)}
              className="w-full rounded-md border bg-background p-2 font-mono text-xs"
              aria-label="Questions file"
            />
          ) : null}

          {mode === "chat" ? (
            <>
              <ol className="list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
                {props.questions.map((question) => (
                  <li key={question.questionId}>{question.text}</li>
                ))}
              </ol>
              <textarea
                name="message"
                rows={4}
                maxLength={8000}
                placeholder="Reply to the agent"
                className="w-full rounded-md border bg-background p-2 text-sm"
              />
            </>
          ) : null}

          <div className="flex flex-wrap items-center gap-2">
            {mode === "guide" && count > 1 ? (
              <>
                <Button type="button" variant="ghost" size="sm" disabled={index === 0} onClick={() => setIndex(index - 1)}>
                  Back
                </Button>
                {!last ? (
                  <Button type="button" variant="outline" size="sm" onClick={() => setIndex(index + 1)}>
                    Next question
                  </Button>
                ) : null}
              </>
            ) : null}
            {mode !== "guide" || last ? (
              <Button type="submit" disabled={pending}>
                Send answers
              </Button>
            ) : null}
          </div>
          {pending ? (
            <p className="text-xs text-muted-foreground" role="status">
              Sending…
            </p>
          ) : null}
          {state.error ? (
            <p className="text-xs font-medium text-destructive" role="alert">
              {state.error}
            </p>
          ) : null}
        </form>
      )}
    </section>
  )
}
