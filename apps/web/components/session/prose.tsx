import type { ReactNode } from "react"

/**
 * Renders a stage's summary as light Markdown: paragraphs, bullet and numbered lists, headings, **bold**,
 * and `code`. React elements only: no HTML from the agent is ever injected.
 */
export function Prose({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  const lines = text.replace(/\r\n/g, "\n").split("\n")
  let index = 0
  while (index < lines.length) {
    const line = lines[index] ?? ""
    if (line.trim() === "") {
      index++
      continue
    }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) {
      blocks.push(
        <p key={index} className="font-semibold">
          {inline(heading[2] ?? "")}
        </p>,
      )
      index++
      continue
    }
    if (/^\s*([-*]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line)
      const items: string[] = []
      while (index < lines.length && /^\s*([-*]|\d+[.)])\s+/.test(lines[index] ?? "")) {
        items.push((lines[index] ?? "").replace(/^\s*([-*]|\d+[.)])\s+/, ""))
        index++
      }
      const List = ordered ? "ol" : "ul"
      blocks.push(
        <List key={index} className={ordered ? "list-decimal space-y-0.5 pl-5" : "list-disc space-y-0.5 pl-5"}>
          {items.map((item, at) => (
            <li key={at}>{inline(item)}</li>
          ))}
        </List>,
      )
      continue
    }
    const paragraph: string[] = []
    while (index < lines.length && (lines[index] ?? "").trim() !== "" && !/^(#{1,4})\s|^\s*([-*]|\d+[.)])\s+/.test(lines[index] ?? "")) {
      paragraph.push(lines[index] ?? "")
      index++
    }
    blocks.push(<p key={index}>{inline(paragraph.join(" "))}</p>)
  }
  return <div className="space-y-2 leading-relaxed">{blocks}</div>
}

function inline(text: string): ReactNode[] {
  const parts: ReactNode[] = []
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`)/g
  let at = 0
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0
    if (start > at) parts.push(text.slice(at, start))
    const token = match[0]
    parts.push(
      token.startsWith("**") ? (
        <strong key={start}>{token.slice(2, -2)}</strong>
      ) : (
        <code key={start} className="rounded bg-muted px-1 font-mono text-[0.85em]">
          {token.slice(1, -1)}
        </code>
      ),
    )
    at = start + token.length
  }
  if (at < text.length) parts.push(text.slice(at))
  return parts
}
