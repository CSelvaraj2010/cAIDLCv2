/**
 * Discussion messages as Markdown (slice 47, as the sample: "Markdown is supported (no raw HTML)"). The body is
 * parsed into a small tree that the web app renders as React elements, so nothing in a message is ever injected
 * as HTML: `<b>` stays the text `<b>`. Supported: paragraphs with line breaks, headings, bullet and numbered lists,
 * quotes, fenced code, inline code, **bold**, *italic*, ~~strike~~, links to http(s) and mailto, and @mentions.
 */

export type MarkdownInline =
  | { kind: "text"; text: string }
  | { kind: "code"; text: string }
  | { kind: "strong" | "em" | "strike"; children: MarkdownInline[] }
  | { kind: "link"; href: string; children: MarkdownInline[] }
  | { kind: "mention"; handle: string }
  | { kind: "break" };

export type MarkdownBlock =
  | { kind: "paragraph"; children: MarkdownInline[] }
  | { kind: "heading"; level: 1 | 2 | 3; children: MarkdownInline[] }
  | { kind: "list"; ordered: boolean; start: number; items: MarkdownInline[][] }
  | { kind: "quote"; blocks: MarkdownBlock[] }
  | { kind: "code"; lang: string | null; text: string };

const LIST_ITEM = /^\s{0,3}([-*+]|\d{1,9}[.)])\s+(.*)$/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)\s*$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;

/** Only links a reader can follow safely: http(s) and mailto. Anything else stays text. */
export function safeHref(href: string): string | null {
  const value = href.trim();
  return /^(https?:\/\/|mailto:)[^\s<>"']+$/i.test(value) ? value : null;
}

export function parseMessage(body: string, depth = 0): MarkdownBlock[] {
  const lines = body.replace(/\r\n?/g, "\n").split("\n");
  const blocks: MarkdownBlock[] = [];
  let index = 0;
  const startsBlock = (line: string) =>
    FENCE.test(line) || HEADING.test(line) || LIST_ITEM.test(line) || (depth < 3 && QUOTE.test(line));
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (line.trim() === "") {
      index++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1] ?? "```";
      const code: string[] = [];
      index++;
      while (index < lines.length && !(lines[index] ?? "").trim().startsWith(marker)) {
        code.push(lines[index] ?? "");
        index++;
      }
      index++;
      blocks.push({ kind: "code", lang: fence[2] || null, text: code.join("\n") });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const level = Math.min((heading[1] ?? "#").length, 3) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, children: parseInline(heading[2] ?? "") });
      index++;
      continue;
    }
    if (depth < 3 && QUOTE.test(line)) {
      const quoted: string[] = [];
      while (index < lines.length && QUOTE.test(lines[index] ?? "")) {
        quoted.push(QUOTE.exec(lines[index] ?? "")?.[1] ?? "");
        index++;
      }
      blocks.push({ kind: "quote", blocks: parseMessage(quoted.join("\n"), depth + 1) });
      continue;
    }
    const first = LIST_ITEM.exec(line);
    if (first) {
      const ordered = /\d/.test(first[1] ?? "");
      const items: string[] = [];
      while (index < lines.length) {
        const item = LIST_ITEM.exec(lines[index] ?? "");
        if (item && /\d/.test(item[1] ?? "") === ordered) {
          items.push(item[2] ?? "");
          index++;
        } else if (items.length > 0 && /^\s{2,}\S/.test(lines[index] ?? "")) {
          // A continuation line belongs to the item above it.
          items[items.length - 1] = `${items[items.length - 1]} ${(lines[index] ?? "").trim()}`;
          index++;
        } else break;
      }
      blocks.push({ kind: "list", ordered, start: ordered ? Number.parseInt(first[1] ?? "1", 10) : 1, items: items.map((item) => parseInline(item)) });
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length && (lines[index] ?? "").trim() !== "" && (paragraph.length === 0 || !startsBlock(lines[index] ?? ""))) {
      paragraph.push(lines[index] ?? "");
      index++;
    }
    const children: MarkdownInline[] = [];
    paragraph.forEach((text, at) => {
      if (at > 0) children.push({ kind: "break" });
      children.push(...parseInline(text));
    });
    blocks.push({ kind: "paragraph", children });
  }
  return blocks;
}

/** Inline Markdown. Delimiters that do not close are kept as text. */
export function parseInline(text: string): MarkdownInline[] {
  const out: MarkdownInline[] = [];
  let buffer = "";
  const flush = () => {
    if (buffer) out.push({ kind: "text", text: buffer });
    buffer = "";
  };
  let at = 0;
  while (at < text.length) {
    const rest = text.slice(at);
    const char = text[at] ?? "";
    if (char === "\\" && /^\\[\\`*_~[\]()#>@-]/.test(rest)) {
      buffer += rest[1];
      at += 2;
      continue;
    }
    if (char === "`") {
      const end = text.indexOf("`", at + 1);
      if (end > at + 1) {
        flush();
        out.push({ kind: "code", text: text.slice(at + 1, end) });
        at = end + 1;
        continue;
      }
    }
    const pair = /^(\*\*|__|~~)/.exec(rest)?.[1] ?? (/^[*_](?![\s*_])/.test(rest) ? char : null);
    if (pair) {
      const end = text.indexOf(pair, at + pair.length + 1);
      const inner = end > 0 ? text.slice(at + pair.length, end) : "";
      // `_` inside a word (snake_case) is not emphasis; neither is an opener followed by a space.
      const wordy = (pair === "_" || pair === "__") && /[A-Za-z0-9]/.test(text[at - 1] ?? "");
      if (end > 0 && inner.trim() === inner && inner.length > 0 && !wordy) {
        flush();
        out.push({ kind: pair === "~~" ? "strike" : pair.length === 2 ? "strong" : "em", children: parseInline(inner) });
        at = end + pair.length;
        continue;
      }
    }
    if (char === "[") {
      const link = /^\[([^\]\n]+)\]\(([^)\s]+)\)/.exec(rest);
      const href = link ? safeHref(link[2] ?? "") : null;
      if (link && href) {
        flush();
        out.push({ kind: "link", href, children: parseInline(link[1] ?? "") });
        at += link[0].length;
        continue;
      }
    }
    if (/^https?:\/\//i.test(rest) && !/[A-Za-z0-9]/.test(text[at - 1] ?? "")) {
      const url = /^https?:\/\/[^\s<>"')\]]+/i.exec(rest)?.[0] ?? "";
      const trimmed = url.replace(/[.,;:!?]+$/, "");
      if (trimmed.length > 8) {
        flush();
        out.push({ kind: "link", href: trimmed, children: [{ kind: "text", text: trimmed }] });
        at += trimmed.length;
        continue;
      }
    }
    if (char === "@") {
      const before = text[at - 1] ?? "";
      const match = /^@([A-Za-z0-9._-]+[A-Za-z0-9_-])/.exec(rest);
      if (match && !/[A-Za-z0-9_.@-]/.test(before)) {
        flush();
        out.push({ kind: "mention", handle: (match[1] ?? "").toLowerCase() });
        at += match[0].length;
        continue;
      }
    }
    buffer += char;
    at++;
  }
  flush();
  return out;
}
