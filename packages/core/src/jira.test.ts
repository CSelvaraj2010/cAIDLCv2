import assert from "node:assert/strict";
import test from "node:test";
import { adfToMarkdown, jiraSite, jiraTracker, markdownToAdf } from "./jira.js";
import { trackerBindingSchema, TrackerError } from "./tracker.js";

type Call = { url: string; method: string; headers: Record<string, string>; body?: unknown };

function fakeJira(responses: { status?: number; body: unknown; text?: string }[]) {
  const calls: Call[] = [];
  const fetch = async (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => {
    calls.push({ url, method: init.method, headers: init.headers, ...(init.body ? { body: JSON.parse(init.body) } : {}) });
    const next = responses.shift() ?? { body: {} };
    const status = next.status ?? 200;
    return { status, ok: status >= 200 && status < 300, json: async () => next.body, text: async () => next.text ?? "" };
  };
  return { calls, fetch };
}

const adf = {
  type: "doc",
  version: 1,
  content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Problem" }] },
    {
      type: "paragraph",
      content: [
        { type: "text", text: "Runs of " },
        { type: "text", text: "spaces", marks: [{ type: "strong" }] },
        { type: "text", text: " break " },
        { type: "text", text: "slugify", marks: [{ type: "code" }] },
        { type: "text", text: ", see " },
        { type: "text", text: "docs", marks: [{ type: "link", attrs: { href: "https://example.com/d" } }] },
        { type: "hardBreak" },
        { type: "mention", attrs: { text: "@Ada" } },
      ],
    },
    {
      type: "bulletList",
      content: [
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "tabs" }] }] },
        { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "newlines" }] }] },
      ],
    },
    { type: "codeBlock", attrs: { language: "js" }, content: [{ type: "text", text: "slugify('a  b')" }] },
    { type: "blockquote", content: [{ type: "paragraph", content: [{ type: "text", text: "quoted" }] }] },
    {
      type: "table",
      content: [
        { type: "tableRow", content: [{ type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "in" }] }] }, { type: "tableHeader", content: [{ type: "paragraph", content: [{ type: "text", text: "out" }] }] }] },
        { type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "a b" }] }] }, { type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: "a-b" }] }] }] },
      ],
    },
  ],
};

test("Jira's document format becomes Markdown the intent can read", () => {
  const markdown = adfToMarkdown(adf);
  assert.equal(
    markdown,
    [
      "## Problem",
      "Runs of **spaces** break `slugify`, see [docs](https://example.com/d)\n@Ada",
      "- tabs\n- newlines",
      "```js\nslugify('a  b')\n```",
      "> quoted",
      "| in | out |\n| --- | --- |\n| a b | a-b |",
    ].join("\n\n"),
  );
  assert.equal(adfToMarkdown(null), "");
  assert.equal(adfToMarkdown("plain"), "plain");
});

test("a comment becomes ADF with links and code marked", () => {
  const doc = markdownToAdf("Delivered.\n\n- Intent: http://localhost:3000/intents/run_1\n- Branch: `aidlc/x`") as {
    content: { content: { text: string; marks?: { type: string; attrs?: { href?: string } }[] }[] }[];
  };
  assert.equal(doc.content.length, 3);
  assert.equal(doc.content[1]?.content[0]?.text, "• Intent: ");
  assert.deepEqual(doc.content[1]?.content[1]?.marks, [{ type: "link", attrs: { href: "http://localhost:3000/intents/run_1" } }]);
  assert.deepEqual(doc.content[2]?.content[1], { type: "text", text: "aidlc/x", marks: [{ type: "code" }] });
});

test("the site is a host, and a Jira binding names one or more projects (slice 43)", () => {
  assert.equal(jiraSite("acme"), "acme.atlassian.net");
  assert.equal(jiraSite("https://Acme.atlassian.net/jira/"), "acme.atlassian.net");
  assert.throws(() => jiraSite("acme net/../x y"), /site's address/);
  const project = { id: "10000", key: "SHOP", name: "Shop" };
  assert.equal(trackerBindingSchema.safeParse({ kind: "jira", teams: [project] }).success, true);
  assert.equal(trackerBindingSchema.safeParse({ kind: "jira", teams: [project, { ...project, id: "2", key: "OPS" }] }).success, true);
  assert.equal(trackerBindingSchema.safeParse({ kind: "jira", teams: [] }).success, false);
  assert.equal(trackerBindingSchema.safeParse({ kind: "linear", teams: [project, { ...project, id: "2", key: "OPS" }] }).success, true);
});

test("the Jira client lists projects and open issues by JQL, reads an issue, comments in ADF, and fetches only its own files", async () => {
  const jira = fakeJira([
    { body: { values: [{ id: "10000", key: "SHOP", name: "Shop" }] } },
    {
      body: {
        issues: [
          {
            id: "10012",
            key: "SHOP-12",
            fields: { summary: "Slugify spaces", updated: "2026-11-20T10:00:00.000+0000", status: { name: "To Do" }, priority: { id: "3", name: "Medium" }, labels: ["bug"], project: { key: "SHOP" } },
          },
        ],
      },
    },
    { body: { issues: [] } },
    {
      body: {
        id: "10012",
        key: "SHOP-12",
        fields: {
          summary: "Slugify spaces",
          updated: "2026-11-20T10:00:00.000+0000",
          status: { name: "To Do" },
          project: { key: "SHOP" },
          description: adf,
          comment: {
            comments: [
              { author: { displayName: "Bo" }, body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Also tabs." }] }] }, created: "2026-11-21T09:00:00.000+0000" },
              { author: { displayName: "Ada" }, body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Seen in prod." }] }] }, created: "2026-11-20T09:00:00.000+0000" },
            ],
          },
          attachment: [{ filename: "cases.json", mimeType: "application/json", size: 40, content: "https://acme.atlassian.net/rest/api/3/attachment/content/1" }],
        },
      },
    },
    { body: { id: "c1" } },
    { body: {}, text: '{"cases": ["a  b"]}' },
  ]);
  const tracker = jiraTracker({ site: "acme", email: "dev@acme.example", token: "atl_secret", fetch: jira.fetch });
  assert.deepEqual(await tracker.teams(), [{ id: "10000", key: "SHOP", name: "Shop" }]);
  assert.equal(jira.calls[0]?.url, "https://acme.atlassian.net/rest/api/3/project/search?maxResults=100");
  assert.equal(jira.calls[0]?.headers.authorization, `Basic ${Buffer.from("dev@acme.example:atl_secret").toString("base64")}`);
  const [issue] = await tracker.issues({ teams: ["SHOP"], query: 'say "hi"' });
  assert.deepEqual(issue, {
    id: "10012",
    key: "SHOP-12",
    title: "Slugify spaces",
    url: "https://acme.atlassian.net/browse/SHOP-12",
    state: "To Do",
    team: "SHOP",
    priority: 3,
    labels: ["bug"],
    updatedAt: "2026-11-20T10:00:00.000Z",
  });
  assert.equal((jira.calls[1]?.body as { jql: string }).jql, 'project in (SHOP) AND statusCategory != Done AND text ~ "say \\"hi\\"" ORDER BY updated DESC');
  await tracker.issues({ teams: ["SHOP"], query: "shop-12" });
  assert.equal((jira.calls[2]?.body as { jql: string }).jql, 'project in (SHOP) AND statusCategory != Done AND key = "SHOP-12" ORDER BY updated DESC');
  const detail = await tracker.issue("SHOP-12");
  assert.match(detail.description, /^## Problem/);
  assert.deepEqual(
    detail.comments.map((comment) => [comment.author, comment.body]),
    [
      ["Ada", "Seen in prod."],
      ["Bo", "Also tabs."],
    ],
  );
  assert.deepEqual(detail.attachments, [{ title: "cases.json", url: "https://acme.atlassian.net/rest/api/3/attachment/content/1", mimeType: "application/json", size: 40 }]);
  await tracker.comment("SHOP-12", "Delivered: https://x.example/i");
  assert.equal(jira.calls[4]?.url, "https://acme.atlassian.net/rest/api/3/issue/SHOP-12/comment");
  assert.equal((jira.calls[4]?.body as { body: { type: string } }).body.type, "doc");
  const downloaded = await tracker.download?.("https://acme.atlassian.net/rest/api/3/attachment/content/1");
  assert.equal(downloaded ? new TextDecoder().decode(downloaded) : null, '{"cases": ["a  b"]}');
  assert.equal(await tracker.download?.("https://evil.example/steal"), null);
  assert.equal(jira.calls.length, 6);
  assert.equal(tracker.complete, undefined);
});

test("a refused Jira login never echoes the token", async () => {
  const refused = fakeJira([{ status: 401, body: { errorMessages: ["Unauthorized"] } }]);
  await assert.rejects(
    jiraTracker({ site: "acme.atlassian.net", email: "dev@acme.example", token: "atl_secret", fetch: refused.fetch }).teams(),
    (error: unknown) => error instanceof TrackerError && error.status === 401 && /email and API token were refused/.test(error.message) && !error.message.includes("atl_secret"),
  );
});
