import assert from "node:assert/strict";
import test from "node:test";
import { parseInline, parseMessage, safeHref } from "./message-markdown.js";

// Slice 47: messages are Markdown with no raw HTML.

test("raw HTML stays text", () => {
  assert.deepEqual(parseMessage("<b>hi</b> <script>x()</script>"), [
    { kind: "paragraph", children: [{ kind: "text", text: "<b>hi</b> <script>x()</script>" }] },
  ]);
});

test("inline marks, code, links and mentions", () => {
  assert.deepEqual(parseInline("**FR-2** is *testable*, see `a_b` and [spec](https://x.test/s) cc @Ada.L"), [
    { kind: "strong", children: [{ kind: "text", text: "FR-2" }] },
    { kind: "text", text: " is " },
    { kind: "em", children: [{ kind: "text", text: "testable" }] },
    { kind: "text", text: ", see " },
    { kind: "code", text: "a_b" },
    { kind: "text", text: " and " },
    { kind: "link", href: "https://x.test/s", children: [{ kind: "text", text: "spec" }] },
    { kind: "text", text: " cc " },
    { kind: "mention", handle: "ada.l" },
  ]);
});

test("unsafe links, snake_case, emails and unclosed marks stay text", () => {
  assert.deepEqual(parseInline("[x](javascript:alert(1)) snake_case_name a@b.co 2 * 3 **open"), [
    { kind: "text", text: "[x](javascript:alert(1)) snake_case_name a@b.co 2 * 3 **open" },
  ]);
  assert.equal(safeHref("mailto:a@b.co"), "mailto:a@b.co");
  assert.equal(safeHref("data:text/html,x"), null);
});

test("bare URLs link without trailing punctuation", () => {
  assert.deepEqual(parseInline("See https://x.test/a."), [
    { kind: "text", text: "See " },
    { kind: "link", href: "https://x.test/a", children: [{ kind: "text", text: "https://x.test/a" }] },
    { kind: "text", text: "." },
  ]);
});

test("blocks: heading, lists, quote, fenced code, line breaks", () => {
  const blocks = parseMessage("# Plan\n\n- one\n- two\n\n3. three\n4. four\n\n> quoted **text**\n\n```ts\nconst a = <div/>\n```\nline one\nline two");
  assert.deepEqual(blocks, [
    { kind: "heading", level: 1, children: [{ kind: "text", text: "Plan" }] },
    { kind: "list", ordered: false, start: 1, items: [[{ kind: "text", text: "one" }], [{ kind: "text", text: "two" }]] },
    { kind: "list", ordered: true, start: 3, items: [[{ kind: "text", text: "three" }], [{ kind: "text", text: "four" }]] },
    { kind: "quote", blocks: [{ kind: "paragraph", children: [{ kind: "text", text: "quoted " }, { kind: "strong", children: [{ kind: "text", text: "text" }] }] }] },
    { kind: "code", lang: "ts", text: "const a = <div/>" },
    { kind: "paragraph", children: [{ kind: "text", text: "line one" }, { kind: "break" }, { kind: "text", text: "line two" }] },
  ]);
});
