/**
 * AI-DLC's hierarchy in colour: phase (a hue each, in methodology order), then stage (inherits its
 * phase's hue), then gate (amber, a human decision). Class strings are literal so Tailwind finds them.
 */
export const PHASES = ["initialization", "ideation", "inception", "construction", "operation"] as const
export type PhaseKey = (typeof PHASES)[number]

type Tone = {
  /** A small solid marker. */
  dot: string
  /** Text in the phase hue. */
  text: string
  /** A tinted chip or panel. */
  soft: string
  /** A solid fill, for progress bars. */
  bar: string
  /** A left rule for cards and rows. */
  rule: string
  /** A top rule for columns and section headers. */
  top: string
}

const tones: Record<PhaseKey, Tone> = {
  initialization: {
    dot: "bg-phase-initialization",
    text: "text-phase-initialization",
    soft: "border-phase-initialization/30 bg-phase-initialization/10 text-phase-initialization",
    bar: "bg-phase-initialization",
    rule: "border-l-phase-initialization",
    top: "border-t-phase-initialization",
  },
  ideation: {
    dot: "bg-phase-ideation",
    text: "text-phase-ideation",
    soft: "border-phase-ideation/30 bg-phase-ideation/10 text-phase-ideation",
    bar: "bg-phase-ideation",
    rule: "border-l-phase-ideation",
    top: "border-t-phase-ideation",
  },
  inception: {
    dot: "bg-phase-inception",
    text: "text-phase-inception",
    soft: "border-phase-inception/30 bg-phase-inception/10 text-phase-inception",
    bar: "bg-phase-inception",
    rule: "border-l-phase-inception",
    top: "border-t-phase-inception",
  },
  construction: {
    dot: "bg-phase-construction",
    text: "text-phase-construction",
    soft: "border-phase-construction/30 bg-phase-construction/10 text-phase-construction",
    bar: "bg-phase-construction",
    rule: "border-l-phase-construction",
    top: "border-t-phase-construction",
  },
  operation: {
    dot: "bg-phase-operation",
    text: "text-phase-operation",
    soft: "border-phase-operation/30 bg-phase-operation/10 text-phase-operation",
    bar: "bg-phase-operation",
    rule: "border-l-phase-operation",
    top: "border-t-phase-operation",
  },
}

/** Neutral tone for columns that are not phases (Draft, Completed, Cancelled) or unknown ids. */
const neutral: Tone = {
  dot: "bg-muted-foreground/40",
  text: "text-muted-foreground",
  soft: "border-border bg-muted text-muted-foreground",
  bar: "bg-muted-foreground/50",
  rule: "border-l-border",
  top: "border-t-border",
}

/** "Construction", "construction" and "aidlc-phase-construction" all name the same phase. */
export function phaseKey(name: string | null | undefined): PhaseKey | undefined {
  const key = (name ?? "").toLowerCase().replace(/^aidlc-phase-/, "")
  return (PHASES as readonly string[]).includes(key) ? (key as PhaseKey) : undefined
}

export function phaseTone(name: string | null | undefined): Tone {
  const key = phaseKey(name)
  return key ? tones[key] : neutral
}
