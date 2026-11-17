import Link from "next/link"
import { cn } from "@workspace/ui/lib/utils"
import { DRAWN_EDGES, type GraphEdge, type GraphNode } from "@/lib/observe"
import { PHASES, phaseKey, phaseTone, type PhaseKey } from "@/lib/phase"

const NODE_W = 212
const NODE_H = 60
const COL_GAP = 64
const ROW_GAP = 14
const HEAD = 36
const PAD = 16

/** How each relation is drawn: provenance solid, use dashed, loose links dotted. */
const edgeStyle: Record<string, { dash?: string; label: string }> = {
  DERIVED_FROM: { label: "derived from" },
  CONSUMES: { dash: "6 4", label: "consumes" },
  PRODUCES: { dash: "2 3", label: "produces" },
  RELATES_TO: { dash: "1 4", label: "relates to" },
  CITES: { dash: "8 3 2 3", label: "cites" },
  COVERS: { dash: "4 2", label: "covers" },
}

type Placed = GraphNode & { x: number; y: number; phase: PhaseKey }

function layout(nodes: GraphNode[]) {
  const phases = PHASES.filter((phase) => nodes.some((node) => (phaseKey(node.phaseId) ?? "initialization") === phase))
  const placed = new Map<string, Placed>()
  let rows = 0
  phases.forEach((phase, column) => {
    const inPhase = nodes.filter((node) => (phaseKey(node.phaseId) ?? "initialization") === phase)
    rows = Math.max(rows, inPhase.length)
    inPhase.forEach((node, row) => {
      placed.set(node.id, { ...node, phase, x: PAD + column * (NODE_W + COL_GAP), y: PAD + HEAD + row * (NODE_H + ROW_GAP) })
    })
  })
  const width = PAD * 2 + phases.length * NODE_W + Math.max(0, phases.length - 1) * COL_GAP
  const height = PAD * 2 + HEAD + rows * (NODE_H + ROW_GAP)
  return { phases, placed, width, height }
}

/** A curve from one node's side to another's; same-column links bow out to the right. */
function path(from: Placed, to: Placed): string {
  const fy = from.y + NODE_H / 2
  const ty = to.y + NODE_H / 2
  if (from.x === to.x) {
    const x = from.x + NODE_W
    const bow = 36 + Math.abs(ty - fy) * 0.15
    return `M ${x} ${fy} C ${x + bow} ${fy}, ${x + bow} ${ty}, ${x + 4} ${ty}`
  }
  const forward = to.x > from.x
  const fx = forward ? from.x + NODE_W : from.x
  const tx = forward ? to.x - 4 : to.x + NODE_W + 4
  const mid = (fx + tx) / 2
  return `M ${fx} ${fy} C ${mid} ${fy}, ${mid} ${ty}, ${tx} ${ty}`
}

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** The Collaborative Graph view: an intent's work products by phase, and how they derive from each other. */
export function GraphView({
  nodes,
  edges,
  selected,
  href,
}: {
  nodes: GraphNode[]
  edges: GraphEdge[]
  selected: string | undefined
  href: (next: Record<string, string | undefined>) => string
}) {
  if (nodes.length === 0) {
    return <p className="p-6 text-sm text-muted-foreground">No work products yet, so there is nothing to graph.</p>
  }
  const { phases, placed, width, height } = layout(nodes)
  const focus = selected ? placed.get(selected) : undefined
  const touches = (edge: GraphEdge) => !!focus && (edge.source === focus.id || edge.target === focus.id)
  const neighbours = new Set(edges.filter(touches).flatMap((edge) => [edge.source, edge.target]))
  const usedLabels = DRAWN_EDGES.filter((label) => edges.some((edge) => edge.label === label))

  return (
    <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_18rem]">
      <div className="min-h-0 overflow-auto bg-muted/20">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b bg-background px-4 py-2 text-xs text-muted-foreground">
          <span>
            {nodes.length} work products · {edges.length} relations
          </span>
          {usedLabels.map((label) => (
            <span key={label} className="flex items-center gap-1.5">
              <svg width="28" height="6" aria-hidden>
                <line x1="0" y1="3" x2="28" y2="3" className="stroke-muted-foreground" strokeWidth="1.5" strokeDasharray={edgeStyle[label]?.dash} />
              </svg>
              {edgeStyle[label]?.label ?? label}
            </span>
          ))}
          <span className="ml-auto">Select a product to trace it.</span>
        </div>
        <svg
          viewBox={`0 0 ${width} ${height}`}
          role="img"
          aria-label="Work product graph"
          preserveAspectRatio="xMinYMin meet"
          className="h-auto w-full font-sans"
          style={{ minWidth: Math.min(width, 880), maxWidth: width * 1.15 }}
        >
          <defs>
            <marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L8,4 L0,8 z" className="fill-muted-foreground" />
            </marker>
            <marker id="arrow-focus" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L8,4 L0,8 z" className="fill-brand" />
            </marker>
          </defs>

          {phases.map((phase, column) => {
            const x = PAD + column * (NODE_W + COL_GAP)
            const tone = phaseTone(phase)
            return (
              <g key={phase}>
                <rect x={x} y={PAD} width={NODE_W} height={3} rx={1.5} className={tone.fill} />
                <text x={x} y={PAD + 22} className={cn("text-[11px] font-semibold uppercase tracking-wide", tone.fill)}>
                  {phase}
                </text>
              </g>
            )
          })}

          {edges.map((edge) => {
            const from = placed.get(edge.source)
            const to = placed.get(edge.target)
            if (!from || !to) return null
            const lit = touches(edge)
            return (
              <path
                key={`${edge.source}>${edge.label}>${edge.target}`}
                d={path(from, to)}
                fill="none"
                strokeWidth={lit ? 2 : 1.25}
                strokeDasharray={edgeStyle[edge.label]?.dash}
                markerEnd={lit ? "url(#arrow-focus)" : "url(#arrow)"}
                className={cn(lit ? "stroke-brand" : "stroke-muted-foreground/50", focus && !lit && "opacity-25")}
              >
                <title>{`${from.title} ${edgeStyle[edge.label]?.label ?? edge.label} ${to.title}`}</title>
              </path>
            )
          })}

          {[...placed.values()].map((node) => {
            const tone = phaseTone(node.phase)
            const isFocus = focus?.id === node.id
            const dim = focus && !isFocus && !neighbours.has(node.id)
            return (
              <Link key={node.id} href={href({ artifact: isFocus ? undefined : node.id })} aria-label={node.title}>
                <g className={cn("transition-opacity", dim && "opacity-35")}>
                  <rect
                    x={node.x}
                    y={node.y}
                    width={NODE_W}
                    height={NODE_H}
                    rx={6}
                    className={cn("fill-card", isFocus ? "stroke-brand" : "stroke-border")}
                    strokeWidth={isFocus ? 2 : 1}
                  />
                  <rect x={node.x} y={node.y} width={4} height={NODE_H} rx={2} className={tone.fill} />
                  <text x={node.x + 14} y={node.y + 24} className="fill-foreground text-[12.5px] font-medium">
                    {clip(node.title, 28)}
                  </text>
                  <text x={node.x + 14} y={node.y + 43} className="fill-muted-foreground text-[11px]">
                    {clip(`${node.type ?? "stage summary"} · ${node.producer ?? "?"}`, 32)}
                  </text>
                  {node.sections > 0 ? (
                    <text x={node.x + NODE_W - 10} y={node.y + 18} textAnchor="end" className="fill-muted-foreground text-[10px]">
                      §{node.sections}
                    </text>
                  ) : null}
                </g>
              </Link>
            )
          })}
        </svg>
      </div>

      <aside className="min-h-0 overflow-y-auto border-l p-4 text-sm" aria-label="Trace">
        {focus ? <Trace focus={focus} edges={edges} placed={placed} href={href} /> : <Summary nodes={[...placed.values()]} edges={edges} />}
      </aside>
    </div>
  )
}

function Trace({
  focus,
  edges,
  placed,
  href,
}: {
  focus: Placed
  edges: GraphEdge[]
  placed: Map<string, Placed>
  href: (next: Record<string, string | undefined>) => string
}) {
  const tone = phaseTone(focus.phase)
  const outgoing = edges.filter((edge) => edge.source === focus.id)
  const incoming = edges.filter((edge) => edge.target === focus.id)
  const row = (edge: GraphEdge, other: string, verb: string) => {
    const node = placed.get(other)
    if (!node) return null
    return (
      <li key={`${edge.source}>${edge.label}>${edge.target}`}>
        <Link href={href({ artifact: node.id })} className={cn("block rounded border border-l-4 p-2 hover:bg-muted", phaseTone(node.phase).rule)}>
          <div className="text-xs text-muted-foreground">{verb}</div>
          <div className="truncate font-medium">{node.title}</div>
        </Link>
      </li>
    )
  }
  return (
    <div className="space-y-4">
      <div className={cn("rounded border border-l-4 p-3", tone.rule)}>
        <div className={cn("text-[11px] font-semibold uppercase tracking-wide", tone.text)}>{focus.phase}</div>
        <div className="mt-1 font-semibold leading-snug">{focus.title}</div>
        <div className="mt-1 text-xs text-muted-foreground">
          {focus.type ?? "stage summary"} · by {focus.producer ?? "?"} · v{focus.version}
          {focus.sections > 0 ? ` · ${focus.sections} sections` : ""}
          {focus.items > 0 ? ` · ${focus.items} items` : ""}
        </div>
        <Link href={href({ view: undefined, tab: undefined, artifact: focus.id })} className="mt-2 inline-block text-xs text-brand hover:underline">
          Open in Session →
        </Link>
      </div>
      <section className="space-y-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">Builds on ({outgoing.length})</h3>
        {outgoing.length === 0 ? <p className="text-xs text-muted-foreground">Nothing upstream.</p> : null}
        <ul className="space-y-1.5">{outgoing.map((edge) => row(edge, edge.target, edgeStyle[edge.label]?.label ?? edge.label))}</ul>
      </section>
      <section className="space-y-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">Used by ({incoming.length})</h3>
        {incoming.length === 0 ? <p className="text-xs text-muted-foreground">Nothing downstream yet.</p> : null}
        <ul className="space-y-1.5">{incoming.map((edge) => row(edge, edge.source, `${edgeStyle[edge.label]?.label ?? edge.label} this`))}</ul>
      </section>
    </div>
  )
}

function Summary({ nodes, edges }: { nodes: Placed[]; edges: GraphEdge[] }) {
  const counts = PHASES.map((phase) => ({ phase, count: nodes.filter((node) => node.phase === phase).length })).filter((entry) => entry.count > 0)
  const linked = new Set(edges.flatMap((edge) => [edge.source, edge.target]))
  const orphans = nodes.filter((node) => !linked.has(node.id))
  return (
    <div className="space-y-4">
      <section className="space-y-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">By phase</h3>
        <ul className="space-y-1">
          {counts.map(({ phase, count }) => (
            <li key={phase} className={cn("flex items-center gap-2 capitalize", phaseTone(phase).text)}>
              <span className={cn("size-2 rounded-full", phaseTone(phase).dot)} aria-hidden />
              {phase}
              <span className="ml-auto tabular-nums text-muted-foreground">{count}</span>
            </li>
          ))}
        </ul>
      </section>
      <section className="space-y-1.5">
        <h3 className="text-xs font-medium text-muted-foreground">Not linked to anything ({orphans.length})</h3>
        <p className="text-xs text-muted-foreground">
          Stage summaries usually stand alone. A typed product with no relation may be missing its upstream citation.
        </p>
        <ul className="space-y-1 text-xs">
          {orphans.slice(0, 12).map((node) => (
            <li key={node.id} className="truncate">
              {node.title}
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
