import { TrackerError, type Tracker, type TrackerIssue, type TrackerIssueDetail } from "./tracker.js";

/**
 * Jira Cloud (ADR 0006, slice 27b) with an Atlassian API token: Basic auth with the account's email. A Jira
 * binding names one site and one project. Jira is commented on but its status is never changed.
 */

type AdfNode = {
  type: string;
  text?: string;
  content?: AdfNode[];
  attrs?: Record<string, unknown>;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
};

function inline(nodes: readonly AdfNode[] | undefined): string {
  return (nodes ?? []).map(inlineNode).join("");
}

function inlineNode(node: AdfNode): string {
  switch (node.type) {
    case "text": {
      let text = node.text ?? "";
      for (const mark of node.marks ?? []) {
        if (mark.type === "code") text = `\`${text}\``;
        else if (mark.type === "strong") text = `**${text}**`;
        else if (mark.type === "em") text = `*${text}*`;
        else if (mark.type === "strike") text = `~~${text}~~`;
        else if (mark.type === "link" && typeof mark.attrs?.href === "string") text = `[${text}](${mark.attrs.href})`;
      }
      return text;
    }
    case "hardBreak":
      return "\n";
    case "mention":
      return String(node.attrs?.text ?? "@someone");
    case "emoji":
      return String(node.attrs?.text ?? node.attrs?.shortName ?? "");
    case "inlineCard":
    case "blockCard":
      return typeof node.attrs?.url === "string" ? `<${node.attrs.url}>` : "";
    case "status":
      return `[${String(node.attrs?.text ?? "")}]`;
    case "date":
      return typeof node.attrs?.timestamp === "string" ? new Date(Number(node.attrs.timestamp)).toISOString().slice(0, 10) : "";
    default:
      return inline(node.content);
  }
}

function block(node: AdfNode, depth: number): string {
  const pad = "  ".repeat(depth);
  switch (node.type) {
    case "paragraph":
      return inline(node.content);
    case "heading":
      return `${"#".repeat(Math.min(Math.max(Number(node.attrs?.level ?? 1), 1), 6))} ${inline(node.content)}`;
    case "bulletList":
    case "orderedList":
      return (node.content ?? [])
        .map((item, index) => {
          const marker = node.type === "orderedList" ? `${index + 1}.` : "-";
          const [first, ...rest] = (item.content ?? []).map((child) => block(child, depth + 1));
          return [`${pad}${marker} ${first ?? ""}`, ...rest.map((line) => (line.startsWith(pad) ? line : `${pad}  ${line}`))].join("\n");
        })
        .join("\n");
    case "codeBlock":
      return `\`\`\`${typeof node.attrs?.language === "string" ? node.attrs.language : ""}\n${inline(node.content)}\n\`\`\``;
    case "blockquote":
      return (node.content ?? [])
        .map((child) => block(child, depth))
        .join("\n\n")
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
    case "rule":
      return "---";
    case "panel":
      return (node.content ?? []).map((child) => block(child, depth)).join("\n\n");
    case "table":
      return (node.content ?? [])
        .map((row, index) => {
          const cells = (row.content ?? []).map((cell) => (cell.content ?? []).map((child) => block(child, 0)).join(" ").replace(/\|/g, "\\|"));
          const line = `| ${cells.join(" | ")} |`;
          return index === 0 ? `${line}\n| ${cells.map(() => "---").join(" | ")} |` : line;
        })
        .join("\n");
    case "mediaSingle":
    case "mediaGroup":
      return "(attachment shown in Jira)";
    default:
      return node.content ? (node.content.some((child) => child.type === "text") ? inline(node.content) : node.content.map((child) => block(child, depth)).join("\n\n")) : inlineNode(node);
  }
}

/** Atlassian Document Format as Markdown, for the intent's text. */
export function adfToMarkdown(document: unknown): string {
  if (typeof document === "string") return document;
  const doc = document as AdfNode | null;
  if (!doc || !Array.isArray(doc.content)) return "";
  return doc.content
    .map((node) => block(node, 0))
    .filter((text) => text.trim().length > 0)
    .join("\n\n")
    .trim();
}

/** A comment's Markdown-ish text as ADF: one paragraph per line, URLs as links, `code` as code. */
export function markdownToAdf(text: string): AdfNode {
  const paragraph = (line: string): AdfNode => {
    const content: AdfNode[] = [];
    const pattern = /(https?:\/\/[^\s)]+)|`([^`]+)`/g;
    let last = 0;
    for (const match of line.matchAll(pattern)) {
      if (match.index > last) content.push({ type: "text", text: line.slice(last, match.index) });
      if (match[1]) content.push({ type: "text", text: match[1], marks: [{ type: "link", attrs: { href: match[1] } }] });
      else if (match[2]) content.push({ type: "text", text: match[2], marks: [{ type: "code" }] });
      last = match.index + match[0].length;
    }
    if (last < line.length) content.push({ type: "text", text: line.slice(last) });
    return { type: "paragraph", content };
  };
  const lines = text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  return { type: "doc", attrs: { version: 1 }, content: lines.map((line) => paragraph(line.replace(/^- /, "• "))) } as AdfNode;
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
  text?(): Promise<string>;
  arrayBuffer?(): Promise<ArrayBuffer>;
}>;

/** The site's host from what a person typed: acme, acme.atlassian.net, or https://acme.atlassian.net/. */
export function jiraSite(site: string): string {
  const host = site.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").toLowerCase();
  if (!/^[a-z0-9][a-z0-9.-]*$/.test(host)) throw new TrackerError(400, "Use the Jira site's address, like acme.atlassian.net");
  return host.includes(".") ? host : `${host}.atlassian.net`;
}

type JiraIssue = {
  id: string;
  key: string;
  fields: {
    summary: string;
    updated: string;
    status?: { name: string } | null;
    priority?: { id: string; name: string } | null;
    labels?: string[];
    project?: { key: string } | null;
    description?: unknown;
    comment?: { comments: { author?: { displayName?: string }; body: unknown; created: string }[] };
    attachment?: { filename: string; mimeType: string; size: number; content: string }[];
  };
};

const FIELDS = ["summary", "status", "priority", "labels", "updated", "project"];

/** A JQL string literal. */
function jqlString(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function jiraTracker(input: { site: string; email: string; token: string; fetch?: Fetch }): Tracker {
  const call = (input.fetch ?? (fetch as unknown as Fetch)) as Fetch;
  const host = jiraSite(input.site);
  const base = `https://${host}`;
  const headers = {
    accept: "application/json",
    authorization: `Basic ${Buffer.from(`${input.email}:${input.token}`).toString("base64")}`,
    "user-agent": "caidlc",
  };
  const request = async <T>(method: string, path: string, doing: string, body?: unknown): Promise<T> => {
    const response = await call(`${base}${path}`, {
      method,
      headers: body === undefined ? headers : { ...headers, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { errorMessages?: string[] };
      const reason =
        response.status === 401
          ? "the Jira email and API token were refused"
          : response.status === 403
            ? "the Jira account may not do this"
            : response.status === 404
              ? "Jira found no such project or issue for this account"
              : (payload.errorMessages?.[0] ?? `Jira answered ${response.status}`);
      throw new TrackerError(response.status === 401 ? 401 : response.status, `Could not ${doing}: ${reason}`);
    }
    return (await response.json().catch(() => ({}))) as T;
  };
  const toIssue = (issue: JiraIssue): TrackerIssue => ({
    id: issue.id,
    key: issue.key,
    title: issue.fields.summary,
    url: `${base}/browse/${issue.key}`,
    state: issue.fields.status?.name ?? "",
    team: issue.fields.project?.key ?? issue.key.split("-")[0] ?? "",
    priority: issue.fields.priority ? Number(issue.fields.priority.id) || null : null,
    labels: issue.fields.labels ?? [],
    updatedAt: new Date(issue.fields.updated).toISOString(),
  });
  return {
    kind: "jira",
    async teams() {
      const page = await request<{ values: { id: string; key: string; name: string }[] }>("GET", "/rest/api/3/project/search?maxResults=100", "list Jira projects");
      return page.values.map((project) => ({ id: project.id, key: project.key, name: project.name }));
    },
    async issues(query) {
      const projects = query.teams.filter((key) => /^[A-Z][A-Z0-9]{0,9}$/.test(key));
      if (projects.length === 0) return [];
      const clauses = [`project in (${projects.join(", ")})`, "statusCategory != Done"];
      const text = query.query?.trim();
      if (text) clauses.push(/^[A-Z][A-Z0-9]+-[1-9][0-9]*$/i.test(text) ? `key = ${jqlString(text.toUpperCase())}` : `text ~ ${jqlString(text)}`);
      const page = await request<{ issues: JiraIssue[] }>("POST", "/rest/api/3/search/jql", "list Jira issues", {
        jql: `${clauses.join(" AND ")} ORDER BY updated DESC`,
        maxResults: Math.min(Math.max(query.first ?? 50, 1), 100),
        fields: FIELDS,
      });
      return page.issues.map(toIssue);
    },
    async issue(key) {
      const fields = [...FIELDS, "description", "comment", "attachment"].join(",");
      const issue = await request<JiraIssue>("GET", `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${fields}`, `read Jira issue ${key}`);
      return {
        ...toIssue(issue),
        description: adfToMarkdown(issue.fields.description),
        comments: (issue.fields.comment?.comments ?? [])
          .map((comment) => ({ author: comment.author?.displayName ?? "someone", body: adfToMarkdown(comment.body), at: new Date(comment.created).toISOString() }))
          .sort((left, right) => left.at.localeCompare(right.at)),
        attachments: (issue.fields.attachment ?? []).map((file) => ({ title: file.filename, url: file.content, mimeType: file.mimeType, size: file.size })),
      } satisfies TrackerIssueDetail;
    },
    async comment(key, text) {
      await request("POST", `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, "comment on the Jira issue", { body: markdownToAdf(text) });
    },
    async download(url) {
      // Only the site's own attachment URLs, so the token is never sent anywhere else.
      if (!url.startsWith(`${base}/`)) return null;
      const response = await call(url, { method: "GET", headers: { ...headers, accept: "*/*" } });
      if (!response.ok) return null;
      if (response.arrayBuffer) return new Uint8Array(await response.arrayBuffer());
      return response.text ? new TextEncoder().encode(await response.text()) : null;
    },
  };
}
