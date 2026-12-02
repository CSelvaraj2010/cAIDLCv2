import Link from "next/link"
import { cn } from "@workspace/ui/lib/utils"

/** The artifact types the stage tools accept as HTML (packages/mcp: wireframes, user flows, mockups). */
const HTML_TYPES = new Set(["wireframes", "user-flow", "mockups"])

/** An artifact whose body is an HTML page rather than Markdown (slice 46). */
export function isHtmlArtifact(type: string | null | undefined, body: string): boolean {
  const start = body.trimStart().slice(0, 200).toLowerCase()
  const looksHtml = start.startsWith("<!doctype html") || start.startsWith("<html")
  return looksHtml || (type !== null && type !== undefined && HTML_TYPES.has(type) && /^<[a-z!]/i.test(start))
}

/**
 * The page's own policy, put first in the frame: inline and https styles, scripts, images and fonts load, but the
 * page cannot call out (no fetch, XHR or WebSocket), submit forms, or navigate the app.
 */
const FRAME_POLICY =
  "default-src 'none'; style-src 'unsafe-inline' https:; script-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: https:; connect-src 'none'; form-action 'none'; base-uri 'none'"

function framed(body: string): string {
  const meta = `<meta http-equiv="Content-Security-Policy" content="${FRAME_POLICY}">`
  // The policy must come before anything that loads: right after <head>, else at the very start.
  return /<head[^>]*>/i.test(body) ? body.replace(/<head[^>]*>/i, (head) => `${head}${meta}`) : `${meta}${body}`
}

/**
 * An HTML work product (slice 46, as the sample): Rendered in a sandboxed frame, or its Source. The frame has an
 * opaque origin (no allow-same-origin), so the page's scripts never reach the app, its cookies, or the parent.
 */
export function HtmlArtifact({
  body,
  source,
  renderedHref,
  sourceHref,
  title,
}: {
  body: string
  source: boolean
  renderedHref: string
  sourceHref: string
  title: string
}) {
  const tab = (active: boolean) =>
    cn("rounded px-2 py-1 text-xs font-medium", active ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")
  return (
    <div className="space-y-2">
      <nav aria-label="Artifact view" className="inline-flex gap-1 rounded-md bg-muted p-1">
        <Link href={renderedHref} className={tab(!source)} aria-current={source ? undefined : "page"} scroll={false}>
          Rendered
        </Link>
        <Link href={sourceHref} className={tab(source)} aria-current={source ? "page" : undefined} scroll={false}>
          Source
        </Link>
      </nav>
      {source ? (
        <pre className="max-h-[70vh] overflow-auto rounded bg-muted/40 p-3 font-mono text-xs whitespace-pre-wrap">{body}</pre>
      ) : (
        <iframe
          title={`${title} (rendered)`}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={framed(body)}
          className="h-[70vh] w-full resize-y rounded border bg-white"
        />
      )}
    </div>
  )
}
