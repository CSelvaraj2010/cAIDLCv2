import type { ReactNode } from "react"
import { parseMessage, type MarkdownBlock, type MarkdownInline, type Mentionable } from "@caidlc/core"
import { cn } from "@workspace/ui/lib/utils"

/**
 * A discussion message as Markdown (slice 47, as the sample: no raw HTML). The body is parsed in core and rendered
 * as React elements only, so HTML in a message shows as text. @mentions of members are highlighted; the viewer's
 * own stands out.
 */
export function MessageBody({ body, members, viewer }: { body: string; members: readonly Mentionable[]; viewer: string }) {
  const handles = new Map(members.map((member) => [member.handle, member]))
  return <div className="space-y-1.5 text-sm leading-relaxed break-words">{parseMessage(body).map((block, index) => renderBlock(block, index, handles, viewer))}</div>
}

function renderBlock(block: MarkdownBlock, key: number, handles: Map<string, Mentionable>, viewer: string): ReactNode {
  const inline = (children: MarkdownInline[]) => children.map((child, index) => renderInline(child, index, handles, viewer))
  switch (block.kind) {
    case "paragraph":
      return <p key={key}>{inline(block.children)}</p>
    case "heading":
      return (
        <p key={key} className={cn("font-semibold", block.level === 1 && "text-base")}>
          {inline(block.children)}
        </p>
      )
    case "list": {
      const List = block.ordered ? "ol" : "ul"
      return (
        <List key={key} start={block.ordered ? block.start : undefined} className={block.ordered ? "list-decimal space-y-0.5 pl-5" : "list-disc space-y-0.5 pl-5"}>
          {block.items.map((item, index) => (
            <li key={index}>{inline(item)}</li>
          ))}
        </List>
      )
    }
    case "quote":
      return (
        <blockquote key={key} className="space-y-1 border-l-2 pl-3 text-muted-foreground">
          {block.blocks.map((inner, index) => renderBlock(inner, index, handles, viewer))}
        </blockquote>
      )
    case "code":
      return (
        <pre key={key} className="overflow-x-auto rounded bg-muted/60 p-2 font-mono text-xs whitespace-pre">
          <code>{block.text}</code>
        </pre>
      )
  }
}

function renderInline(node: MarkdownInline, key: number, handles: Map<string, Mentionable>, viewer: string): ReactNode {
  const children = (nodes: MarkdownInline[]) => nodes.map((child, index) => renderInline(child, index, handles, viewer))
  switch (node.kind) {
    case "text":
      return <span key={key}>{node.text}</span>
    case "break":
      return <br key={key} />
    case "code":
      return (
        <code key={key} className="rounded bg-muted px-1 font-mono text-[0.85em]">
          {node.text}
        </code>
      )
    case "strong":
      return <strong key={key}>{children(node.children)}</strong>
    case "em":
      return <em key={key}>{children(node.children)}</em>
    case "strike":
      return <s key={key}>{children(node.children)}</s>
    case "link":
      return (
        <a key={key} href={node.href} target="_blank" rel="noopener noreferrer nofollow" className="text-brand underline underline-offset-2">
          {children(node.children)}
        </a>
      )
    case "mention": {
      const member = handles.get(node.handle)
      if (node.handle === "quorum") {
        return (
          <span key={key} className="rounded bg-muted px-0.5 font-medium">
            @quorum
          </span>
        )
      }
      if (!member) return <span key={key}>@{node.handle}</span>
      return (
        <span
          key={key}
          title={member.name}
          className={cn("rounded px-0.5 font-medium", member.personId === viewer ? "bg-gate/30" : "bg-brand/10 text-brand")}
        >
          @{node.handle}
        </span>
      )
    }
  }
}
