import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import {
  artifactSchema,
  artifactWriteSchema,
  codekbSlugs,
  focusCodekb,
  graphLinkSchema,
  appendPracticeLine,
  candidateIdFor,
  memoryFiles,
  practiceLine,
  practiceMarker,
  type Artifact,
  type LearningCandidate,
  type LearningProposal,
  type PracticeAppend,
  type Diary,
  type DiaryListing,
  type DiaryWrite,
  type DomainKnowledge,
  type KnowledgeDocument,
  type KnowledgeListing,
  type KnowledgeWrite,
  type Memory,
  type MemoryDocument,
  type MemoryFile,
  type MemoryListing,
  type MemoryWrite,
  type ArtifactStore,
  type ArtifactWrite,
  type Codekb,
  type CodekbListing,
  type CodekbPublication,
  type CodekbPublish,
  type CodekbStage,
  type CodekbStore,
  type Graph,
  type GraphCurrent,
  type GraphEdge,
  type GraphItem,
  type GraphLink,
  type GraphProjection,
  type GraphSection,
} from "@caidlc/core";
import { buildToolHandlers, toolNames, type McpScope, type ToolResult } from "./handlers.js";

const scope: McpScope = {
  intentId: "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c",
  executionId: "run_mcp",
  stageInstanceId: "run_mcp:author",
  stageId: "author",
  spaceId: null,
};

test("create stamps scope provenance, drops reserved props, and omits the body", async () => {
  const { artifacts, handlers } = harness();
  const result = await handlers.create_artifact?.({
    artifactType: "requirements-analysis",
    id: "requirements-analysis",
    title: "Requirements",
    content: "secret sentence\n",
    props: { intent_id: "spoof", note: "kept", priority: 1 },
  });
  assert.ok(result);
  assert.equal(result.isError, undefined);
  const ack = json(result) as { id: string; artifactType: string; content?: string; links: unknown[] };
  assert.equal(ack.id, "requirements-analysis");
  assert.equal(ack.artifactType, "requirements-analysis");
  assert.equal(ack.content, undefined);
  assert.deepEqual(ack.links, []);
  assert.equal(result.content[0].text.includes("secret sentence"), false);
  const stored = await artifacts.currentByStage(scope.intentId, "requirements-analysis");
  assert.equal(stored?.sessionId, scope.intentId);
  assert.equal(stored?.executionId, scope.executionId);
  assert.equal(stored?.stageInstanceId, scope.stageInstanceId);
  assert.deepEqual(stored?.props, { note: "kept", priority: "1" });
});

test("invalid YAML and HTML are refused before a write", async () => {
  const { artifacts, graph, handlers } = harness();
  const yaml = await handlers.create_artifact?.({
    artifactType: "requirements-analysis",
    id: "broken",
    content: "```yaml\nrequirements: [\n```\n",
  });
  const html = await handlers.create_artifact?.({
    artifactType: "requirements-analysis",
    id: "page",
    content: "  <!DOCTYPE html><html></html>",
  });
  assert.equal(yaml?.isError, true);
  assert.match(yaml?.content[0].text ?? "", /graph write rejected/);
  assert.equal(html?.isError, true);
  assert.equal(artifacts.rows.length, 0);
  assert.equal(graph.projected.length, 0);

  const visual = await handlers.create_artifact?.({
    artifactType: "wireframes",
    id: "screen",
    content: "<!doctype html><html></html>",
  });
  assert.equal(visual?.isError, undefined);
  assert.equal(artifacts.rows.length, 1);
});

test("update of a missing id fails", async () => {
  const { handlers } = harness();
  const result = await handlers.update_artifact?.({ id: "missing", props: { title: "Later" } });
  assert.equal(result?.isError, true);
  assert.match(result?.content[0].text ?? "", /Unknown artifact missing/);
});

test("link rejects a non-business edge and a missing target", async () => {
  const { graph, handlers } = harness();
  await handlers.create_artifact?.({ artifactType: "notes", id: "source", content: "hello" });
  const edge = await handlers.link_artifacts?.({ fromId: "source", toId: "target", edge: "CITES" });
  const missing = await handlers.link_artifacts?.({ fromId: "source", toId: "target", edge: "PRODUCES" });
  assert.equal(edge?.isError, true);
  assert.match(edge?.content[0].text ?? "", /not an allowed business edge/);
  assert.equal(missing?.isError, true);
  assert.match(missing?.content[0].text ?? "", /Unknown artifact target/);
  assert.equal(graph.links.length, 0);
});

test("summary omits content", async () => {
  const { handlers } = harness();
  await handlers.create_artifact?.({
    artifactType: "requirements-analysis",
    id: "requirements-analysis",
    title: "Requirements",
    content: "# Title\n\nsecret sentence\n",
  });
  const summary = await handlers.get_artifact?.({ id: "requirements-analysis", mode: "summary" });
  const body = json(summary!) as { content?: string; contentLength: number; title: string };
  assert.equal(summary?.isError, undefined);
  assert.equal(body.content, undefined);
  assert.equal(body.title, "Requirements");
  assert.ok(body.contentLength > 0);
  assert.equal(summary?.content[0].text.includes("secret sentence"), false);
});

test("get_items filters by label", async () => {
  const { artifacts, graph, handlers } = harness();
  const requirements = seed(artifacts, { stage: "requirements-analysis", artifactType: "requirements-analysis" });
  const stories = seed(artifacts, { stage: "user-stories", artifactType: "user-stories", body: "stories" });
  graph.items.push(
    typedItem(requirements.id, "requirements", "Requirement", "req-login", "Login"),
    typedItem(requirements.id, "requirements", "Requirement", "req-nice", "Nice"),
    typedItem(stories.id, "stories", "Story", "story-color", "Color"),
  );
  const result = await handlers.get_items?.({ itemType: "Requirement" });
  const rows = json(result!) as { slug: string; label: string }[];
  assert.deepEqual(
    rows.map((row) => row.slug),
    ["req-login", "req-nice"],
  );
  const filtered = json((await handlers.get_items?.({ itemType: "Story", artifactType: "user-stories" }))!) as {
    artifactId: string;
  }[];
  assert.deepEqual(
    filtered.map((row) => row.artifactId),
    ["user-stories"],
  );
});

test("coverage finds an uncovered must-have", async () => {
  const { graph, handlers } = harness();
  graph.items.push(
    typedItem("11111111-1111-4111-8111-111111111111", "requirements", "Requirement", "req-login", "Login", {
      priority: "Must",
    }),
    typedItem("11111111-1111-4111-8111-111111111111", "requirements", "Requirement", "req-nice", "Nice", {
      priority: "Should",
    }),
    typedItem("22222222-2222-4222-8222-222222222222", "stories", "Story", "story-color", "Color", {
      covers: ["req-nice", "req-missing"],
    }),
    typedItem("33333333-3333-4333-8333-333333333333", "components", "Component", "auth-service", "Auth", {
      depends_on: ["user-store"],
    }),
    typedItem("33333333-3333-4333-8333-333333333333", "components", "Component", "user-store", "Users", {
      depends_on: ["auth-service"],
    }),
    typedItem("44444444-4444-4444-8444-444444444444", "unit-of-work-story-map", "StoryMapEntry", "map-auth", "Auth", {
      unit: "auth",
      stories: ["story-color"],
    }),
  );
  const report = json((await handlers.get_coverage?.({ unitSlug: "auth" }))!) as {
    uncoveredMustHave: { slug: string }[];
    uncoveredRequirements: { slug: string }[];
    unknownReferences: { ref: string }[];
    componentCycles: string[];
    unit: { storyIds: string[] };
  };
  assert.deepEqual(
    report.uncoveredMustHave.map((item) => item.slug),
    ["req-login"],
  );
  assert.deepEqual(
    report.uncoveredRequirements.map((item) => item.slug),
    ["req-login"],
  );
  assert.deepEqual(report.unknownReferences.map((item) => item.ref), ["req-missing"]);
  assert.deepEqual(report.componentCycles, ["auth-service", "user-store"]);
  assert.deepEqual(report.unit.storyIds, ["story-color"]);
});

test("neighbors follow direction", async () => {
  const { artifacts, graph, handlers } = harness();
  await handlers.create_artifact?.({ artifactType: "notes", id: "source", content: "source" });
  await handlers.create_artifact?.({ artifactType: "notes", id: "produced", content: "produced" });
  await handlers.create_artifact?.({ artifactType: "notes", id: "incoming", content: "incoming" });
  const linked = await handlers.link_artifacts?.({ fromId: "source", toId: "produced", edge: "PRODUCES" });
  assert.equal(linked?.isError, undefined);
  const source = await artifacts.currentByStage(scope.intentId, "source");
  const incoming = await artifacts.currentByStage(scope.intentId, "incoming");
  assert.ok(source && incoming);
  graph.edges.push({
    source: { kind: "artifact", type: "artifact", slug: incoming.id },
    label: "RELATES_TO",
    target: { kind: "artifact", type: "artifact", slug: source.id },
  });
  const outbound = json((await handlers.get_artifact_neighbors?.({ id: "source", direction: "out" }))!) as {
    id: string;
  }[];
  const inbound = json((await handlers.get_artifact_neighbors?.({ id: "source", direction: "in" }))!) as {
    id: string;
  }[];
  const produces = json(
    (await handlers.get_artifact_neighbors?.({ id: "source", edge: "PRODUCES", direction: "out" }))!,
  ) as { id: string }[];
  assert.deepEqual(outbound.map((row) => row.id), ["produced"]);
  assert.deepEqual(inbound.map((row) => row.id), ["incoming"]);
  assert.deepEqual(produces.map((row) => row.id), ["produced"]);
  assert.equal(JSON.stringify(produces).includes("source document body"), false);
});

test("search returns a bounded snippet", async () => {
  const { handlers } = harness();
  const token = "unforgettable-token";
  await handlers.create_artifact?.({
    artifactType: "requirements-analysis",
    id: "requirements-analysis",
    title: "Requirements",
    content: `${"x".repeat(400)}${token}${"y".repeat(400)}`,
  });
  const empty = await handlers.search_graph?.({ query: "   " });
  assert.equal(empty?.isError, true);
  assert.match(empty?.content[0].text ?? "", /query is required/);
  const result = await handlers.search_graph?.({ query: token });
  const rows = json(result!) as { id: string; snippet: string; content?: string }[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.id, "requirements-analysis");
  assert.equal(rows[0]?.content, undefined);
  assert.match(rows[0]?.snippet ?? "", new RegExp(token));
  assert.ok((rows[0]?.snippet.length ?? 0) < 700);
});

test("only reverse engineering stages a code knowledge base document", async () => {
  const codekb = new MemoryCodekb();
  const spaceId = "11111111-1111-4111-8111-111111111111";
  const refused = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope,
    codekb,
  });
  const blocked = await refused.stage_codekb_artifact?.({ repo: "api", slug: "architecture", content: "now" });
  assert.equal(blocked?.isError, true);
  assert.match(blocked?.content[0].text ?? "", /only reverse engineering/);

  const author = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope: { ...scope, stageId: "reverse-engineering", spaceId },
    codekb,
  });
  const staged = await author.stage_codekb_artifact?.({ repo: "api", slug: "architecture", content: "shared prose" });
  assert.equal(staged?.isError, undefined);
  assert.equal(staged?.content[0].text.includes("shared prose"), false);
  const missing = json((await author.get_codekb?.({ repo: "api" }))!);
  assert.equal(missing, null);

  await codekb.publish({
    spaceId,
    intentId: scope.intentId,
    executionId: scope.executionId,
    stageInstanceId: "run_mcp:reverse-engineering",
  });
  assert.equal(await codekb.get(spaceId, "api"), undefined);

  for (const slug of codekbSlugs) {
    await author.stage_codekb_artifact?.({ repo: "api", slug, content: `${slug} body` });
  }
  const published = await codekb.publish({
    spaceId,
    intentId: scope.intentId,
    executionId: scope.executionId,
    stageInstanceId: "run_mcp:reverse-engineering",
  });
  assert.equal(published[0]?.generation, 1);

  const readerScope: McpScope = {
    ...scope,
    intentId: "22222222-2222-4222-8222-222222222222",
    stageId: "requirements-analysis",
    spaceId,
  };
  const reader = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope: readerScope,
    codekb,
  });
  const store = json((await reader.get_codekb?.({ repo: "api" }))!) as {
    generation: number;
    documents: { slug: string; content: string }[];
  };
  assert.equal(store.generation, 1);
  assert.equal(store.documents.find((document) => document.slug === "architecture")?.content, "architecture body");
  const readerNames = toolNames("reader", { codekb: true });
  const authorNames = toolNames("author", { codekb: true });
  assert.equal(readerNames.includes("get_codekb"), true);
  assert.equal(readerNames.includes("stage_codekb_artifact"), false);
  assert.equal(authorNames.includes("stage_codekb_artifact"), true);

  const stored = await codekb.get(spaceId, "api");
  for (const slug of codekbSlugs) {
    await author.stage_codekb_artifact?.({ repo: "api", slug, content: `${slug} body` });
  }
  const same = await codekb.publish({
    spaceId,
    intentId: scope.intentId,
    executionId: scope.executionId,
    stageInstanceId: "run_mcp:reverse-engineering",
  });
  assert.equal(same[0]?.generation, 1);
  assert.equal(await codekb.get(spaceId, "api"), stored);

  for (const slug of codekbSlugs) {
    const content = slug === "architecture" ? "architecture replaced" : `${slug} body`;
    await author.stage_codekb_artifact?.({ repo: "api", slug, content });
  }
  const replaced = await codekb.publish({
    spaceId,
    intentId: scope.intentId,
    executionId: scope.executionId,
    stageInstanceId: "run_mcp:reverse-engineering",
  });
  assert.equal(replaced[0]?.generation, 2);
  const merged = await codekb.get(spaceId, "api");
  assert.equal(merged?.documents.find((document) => document.slug === "architecture")?.body, "architecture replaced");
  assert.equal(
    merged?.documents.find((document) => document.slug === "business-overview")?.body,
    "business-overview body",
  );
  await codekb.stage({
    intentId: scope.intentId,
    repo: "api",
    slug: "architecture",
    body: "partial only",
  });
  const skipped = await codekb.publish({
    spaceId,
    intentId: scope.intentId,
    executionId: scope.executionId,
    stageInstanceId: "run_mcp:reverse-engineering",
  });
  assert.deepEqual(skipped, []);
  assert.equal((await codekb.get(spaceId, "api"))?.generation, 2);
  assert.equal(
    (await codekb.get(spaceId, "api"))?.documents.find((document) => document.slug === "business-overview")?.body,
    "business-overview body",
  );
});

test("domain knowledge is shared by the space and stays out of the intent", async () => {
  const knowledge = new MemoryDomainKnowledge();
  const spaceId = "11111111-1111-4111-8111-111111111111";
  const closed = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope,
    knowledge,
  });
  const blocked = await closed.record_domain_knowledge?.({ path: "glossary.md", content: "A term." });
  assert.equal(blocked?.isError, true);
  assert.match(blocked?.content[0].text ?? "", /no space/);
  assert.deepEqual(json((await closed.list_domain_knowledge?.({}))!), []);

  const author = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope: { ...scope, stageId: "requirements-analysis", spaceId },
    knowledge,
  });
  const recorded = await author.record_domain_knowledge?.({ path: "aidlc-shared/glossary.md", content: "A term." });
  assert.equal(recorded?.isError, undefined);
  assert.equal(recorded?.content[0].text.includes("A term."), false);
  await author.record_domain_knowledge?.({ path: "notes.md", content: "Keep." });
  const replaced = await author.record_domain_knowledge?.({ path: "notes.md", content: "Replaced." });
  assert.equal(replaced?.isError, undefined);
  const escaped = await author.record_domain_knowledge?.({ path: "../secret.md", content: "no" });
  assert.equal(escaped?.isError, true);

  const reader = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope: {
      ...scope,
      intentId: "22222222-2222-4222-8222-222222222222",
      stageId: "code-generation",
      spaceId,
    },
    knowledge,
  });
  const document = json((await reader.get_domain_knowledge?.({ path: "notes.md" }))!) as { content: string };
  assert.equal(document.content, "Replaced.");
  const kept = json((await reader.get_domain_knowledge?.({ path: "aidlc-shared/glossary.md" }))!) as {
    content: string;
  };
  assert.equal(kept.content, "A term.");
  const empty = await author.record_domain_knowledge?.({ path: "notes.md", content: "" });
  assert.equal(empty?.isError, true);
  const listed = json((await reader.list_domain_knowledge?.({}))!) as { path: string; content?: string }[];
  assert.deepEqual(
    listed.map((entry) => entry.path),
    ["aidlc-shared/glossary.md", "notes.md"],
  );
  assert.equal(listed.some((entry) => entry.content !== undefined), false);
  assert.equal(toolNames("reader", { knowledge: true }).includes("get_domain_knowledge"), true);
  assert.equal(toolNames("reader", { knowledge: true }).includes("record_domain_knowledge"), false);
  assert.equal(toolNames("author", { knowledge: true }).includes("record_domain_knowledge"), true);
});

test("memory is shared by the space and a diary stays with its intent", async () => {
  const memory = new MemoryMemory();
  const spaceId = "11111111-1111-4111-8111-111111111111";
  const closed = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope,
    memory,
  });
  const blocked = await closed.record_memory?.({ file: "team.md", content: "We merge to main." });
  assert.equal(blocked?.isError, true);
  assert.match(blocked?.content[0].text ?? "", /no space/);
  assert.deepEqual(json((await closed.list_memory?.({}))!), []);
  const noted = await closed.record_stage_diary?.({ content: "Noted." });
  assert.equal(noted?.isError, undefined);
  assert.equal(noted?.content[0].text.includes("Noted."), false);

  const author = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope: { ...scope, stageId: "requirements-analysis", spaceId },
    memory,
  });
  const recorded = await author.record_memory?.({ file: "team.md", content: "We merge to main." });
  assert.equal(recorded?.isError, undefined);
  assert.equal(recorded?.content[0].text.includes("We merge to main."), false);
  await author.record_memory?.({ file: "project.md", content: "Package checks." });
  const replaced = await author.record_memory?.({ file: "team.md", content: "We merge to develop." });
  assert.equal(replaced?.isError, undefined);
  const org = await author.record_memory?.({ file: "org.md", content: "changed" });
  assert.equal(org?.isError, true);
  assert.match(org?.content[0].text ?? "", /framework default/);
  const empty = await author.record_memory?.({ file: "team.md", content: "" });
  assert.equal(empty?.isError, true);
  const ownDiary = await author.record_stage_diary?.({ content: "## Interpretations\n- kept" });
  assert.equal(ownDiary?.isError, undefined);

  const reader = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope: {
      ...scope,
      intentId: "22222222-2222-4222-8222-222222222222",
      stageId: "code-generation",
      spaceId,
    },
    memory,
  });
  const team = json((await reader.get_memory?.({ file: "team.md" }))!) as { content: string };
  assert.equal(team.content, "We merge to develop.");
  const project = json((await reader.get_memory?.({ file: "project.md" }))!) as { content: string };
  assert.equal(project.content, "Package checks.");
  const framework = json((await reader.get_memory?.({ file: "org.md" }))!) as { content: string; intentId: string | null };
  assert.equal(framework.content, "Org defaults.\n");
  assert.equal(framework.intentId, null);
  const listed = json((await reader.list_memory?.({}))!) as { file: string; content?: string }[];
  assert.deepEqual(
    listed.map((entry) => entry.file),
    ["org.md", "team.md", "project.md"],
  );
  assert.equal(listed.some((entry) => entry.content !== undefined), false);
  const foreign = json((await reader.list_stage_diaries?.({}))!);
  assert.deepEqual(foreign, []);
  assert.equal(json((await reader.get_stage_diary?.({ stageId: "requirements-analysis" }))!), null);

  const sameIntent = buildToolHandlers({
    artifacts: new MemoryArtifacts(),
    graph: new MemoryGraph(new MemoryArtifacts()),
    scope: { ...scope, stageId: "code-generation", spaceId },
    memory,
  });
  const diary = json((await sameIntent.get_stage_diary?.({ stageId: "requirements-analysis" }))!) as {
    content: string;
  };
  assert.equal(diary.content, "## Interpretations\n- kept");
  const diaries = json((await sameIntent.list_stage_diaries?.({}))!) as { stageId: string; content?: string }[];
  assert.deepEqual(
    diaries.map((entry) => entry.stageId),
    ["author", "requirements-analysis"],
  );
  assert.equal(diaries.some((entry) => entry.content !== undefined), false);
  const escaped = await sameIntent.get_stage_diary?.({ stageId: "../secret" });
  assert.equal(escaped?.isError, true);
  assert.equal(toolNames("reader", { memory: true }).includes("get_memory"), true);
  assert.equal(toolNames("reader", { memory: true }).includes("get_stage_diary"), true);
  assert.equal(toolNames("reader", { memory: true }).includes("record_memory"), false);
  assert.equal(toolNames("reader", { memory: true }).includes("record_stage_diary"), false);
  assert.equal(toolNames("author", { memory: true }).includes("record_stage_diary"), true);
  assert.equal(toolNames("author", { memory: true }).includes("propose_learning"), false);
  assert.equal(toolNames("author", { memory: true, learnings: true }).includes("propose_learning"), true);
  assert.equal(toolNames("reader", { memory: true, learnings: true }).includes("propose_learning"), false);
});

test("a reader tool list excludes writes", () => {
  const reader = toolNames("reader");
  const author = toolNames("author");
  assert.equal(reader.includes("get_coverage"), true);
  assert.equal(reader.includes("list_domain_knowledge"), false);
  assert.equal(reader.includes("record_domain_knowledge"), false);
  assert.equal(author.includes("record_domain_knowledge"), false);
  assert.equal(reader.includes("list_memory"), false);
  assert.equal(reader.includes("record_stage_diary"), false);
  assert.equal(author.includes("record_memory"), false);
  assert.equal(reader.includes("create_artifact"), false);
  assert.equal(reader.includes("update_artifact"), false);
  assert.equal(reader.includes("link_artifacts"), false);
  assert.equal(author.includes("create_artifact"), true);
  assert.equal(author.includes("link_artifacts"), true);
});

function harness(): {
  artifacts: MemoryArtifacts;
  graph: MemoryGraph;
  handlers: Record<string, (args: Record<string, unknown>) => Promise<ToolResult>>;
} {
  const artifacts = new MemoryArtifacts();
  const graph = new MemoryGraph(artifacts);
  return { artifacts, graph, handlers: buildToolHandlers({ artifacts, graph, scope }) };
}

function json(result: ToolResult): unknown {
  assert.equal(result.isError, undefined);
  return JSON.parse(result.content[0].text);
}

function seed(
  artifacts: MemoryArtifacts,
  input: { stage: string; artifactType: string; body?: string },
): Artifact {
  const artifact = artifactSchema.parse({
    id: randomUUID(),
    sessionId: scope.intentId,
    stage: input.stage,
    version: 1,
    body: input.body ?? "body",
    executionId: "run_seed",
    stageInstanceId: "seed",
    createdAt: "2026-11-11T00:00:00.000Z",
    supersededAt: null,
    artifactType: input.artifactType,
    title: input.stage,
    props: {},
  });
  artifacts.rows.push(artifact);
  return artifact;
}

function typedItem(
  artifactId: string,
  type: GraphItem["type"],
  label: string,
  slug: string,
  title: string,
  props: GraphItem["props"] = {},
): GraphItem {
  return { artifactId, type, label, slug, title, ordinal: 0, props };
}

class MemoryMemory implements Memory {
  documents = new Map<string, MemoryDocument>();
  diaries = new Map<string, Diary>();
  candidates: LearningCandidate[] = [];

  async migrate(): Promise<void> {}

  async ensure(spaceId: string): Promise<void> {
    for (const file of memoryFiles) {
      const key = `${spaceId}:${file}`;
      if (this.documents.has(key)) continue;
      this.documents.set(key, {
        spaceId,
        file,
        body: file === "org.md" ? "Org defaults.\n" : `${file} seed\n`,
        intentId: null,
        executionId: null,
        stageInstanceId: null,
      });
    }
  }

  async list(spaceId: string): Promise<MemoryListing[]> {
    await this.ensure(spaceId);
    return memoryFiles
      .filter((file) => this.documents.has(`${spaceId}:${file}`))
      .map((file) => ({ file }));
  }

  async get(spaceId: string, file: MemoryFile): Promise<MemoryDocument | undefined> {
    await this.ensure(spaceId);
    return this.documents.get(`${spaceId}:${file}`);
  }

  async record(input: MemoryWrite): Promise<void> {
    await this.ensure(input.spaceId);
    this.documents.set(`${input.spaceId}:${input.file}`, { ...input });
  }

  async listDiaries(intentId: string): Promise<DiaryListing[]> {
    return [...this.diaries.values()]
      .filter((diary) => diary.intentId === intentId)
      .map((diary) => ({ stageId: diary.stageId }))
      .sort((left, right) => left.stageId.localeCompare(right.stageId));
  }

  async getDiary(intentId: string, stageId: string): Promise<Diary | undefined> {
    return this.diaries.get(`${intentId}:${stageId}`);
  }

  async recordDiary(input: DiaryWrite): Promise<void> {
    this.diaries.set(`${input.intentId}:${input.stageId}`, { ...input });
  }

  async proposeLearning(input: LearningProposal): Promise<LearningCandidate> {
    const candidateId = candidateIdFor(input.text);
    const existing = this.candidates.find(
      (candidate) =>
        candidate.executionId === input.executionId &&
        candidate.stageInstanceId === input.stageInstanceId &&
        candidate.candidateId === candidateId,
    );
    if (existing) {
      if (existing.text !== input.text || existing.heading !== input.heading || existing.stageId !== input.stageId) {
        throw new Error(`Execution ${input.executionId} already records learning ${candidateId}`);
      }
      return existing;
    }
    const candidate: LearningCandidate = { ...input, candidateId };
    this.candidates.push(candidate);
    return candidate;
  }

  async learningCandidates(executionId: string, stageInstanceId: string): Promise<LearningCandidate[]> {
    return this.candidates
      .filter((candidate) => candidate.executionId === executionId && candidate.stageInstanceId === stageInstanceId)
      .sort((left, right) => left.candidateId.localeCompare(right.candidateId));
  }

  async appendPractice(input: PracticeAppend): Promise<{ appended: boolean }> {
    await this.ensure(input.spaceId);
    const key = `${input.spaceId}:${input.file}`;
    const document = this.documents.get(key);
    if (!document) throw new Error(`Memory ${input.file} is not in the space`);
    const marker = practiceMarker(input.intentId, input.stageId, input.text);
    const line = practiceLine(input.text, input.learnedOn, marker);
    const next = appendPracticeLine(document.body, input.heading, line, marker);
    if (next === document.body) return { appended: false };
    this.documents.set(key, { ...document, ...input, body: next });
    return { appended: true };
  }

  templatesStored = new Map<string, { id: string; body: string }>();

  async ensureTemplates(spaceId: string, templates: readonly { id: string; body: string }[]): Promise<void> {
    for (const template of templates) {
      const key = `${spaceId}:${template.id}`;
      if (this.templatesStored.has(key)) continue;
      this.templatesStored.set(key, { id: template.id, body: template.body });
    }
  }

  async templates(spaceId: string): Promise<{ id: string; body: string }[]> {
    return [...this.templatesStored.entries()]
      .filter(([key]) => key.startsWith(`${spaceId}:`))
      .map(([, template]) => template)
      .sort((left, right) => left.id.localeCompare(right.id));
  }
}

class MemoryDomainKnowledge implements DomainKnowledge {
  documents = new Map<string, KnowledgeDocument>();

  async migrate(): Promise<void> {}

  async list(spaceId: string): Promise<KnowledgeListing[]> {
    return [...this.documents.values()]
      .filter((document) => document.spaceId === spaceId)
      .map((document) => ({ path: document.path }))
      .sort((left, right) => left.path.localeCompare(right.path));
  }

  async get(spaceId: string, path: string): Promise<KnowledgeDocument | undefined> {
    return this.documents.get(`${spaceId}:${path}`);
  }

  async record(input: KnowledgeWrite): Promise<void> {
    this.documents.set(`${input.spaceId}:${input.path}`, { ...input });
  }
}

class MemoryCodekb implements Codekb {
  staged = new Map<string, Map<string, string>>();
  stores = new Map<string, CodekbStore>();

  async migrate(): Promise<void> {}

  async stage(input: CodekbStage): Promise<void> {
    const key = `${input.intentId}:${input.repo}`;
    const documents = this.staged.get(key) ?? new Map<string, string>();
    documents.set(input.slug, input.body);
    this.staged.set(key, documents);
  }

  async get(spaceId: string, repo: string): Promise<CodekbStore | undefined> {
    return this.stores.get(`${spaceId}:${repo}`);
  }

  async list(spaceId: string): Promise<CodekbListing[]> {
    return [...this.stores.values()]
      .filter((store) => store.spaceId === spaceId)
      .map((store) => ({ repo: store.repo, generation: store.generation }));
  }

  async publish(input: CodekbPublish): Promise<CodekbPublication[]> {
    const published: CodekbPublication[] = [];
    for (const [key, documents] of this.staged) {
      if (!key.startsWith(`${input.intentId}:`)) continue;
      const repo = key.slice(input.intentId.length + 1);
      const previous = this.stores.get(`${input.spaceId}:${repo}`);
      const staged = codekbSlugs.flatMap((slug) => {
        const body = documents.get(slug);
        return body === undefined ? [] : [{ slug, body }];
      });
      const focused = focusCodekb(previous?.documents ?? [], staged);
      if (!focused.complete) continue;
      if (previous && !focused.changed) {
        this.staged.delete(key);
        published.push({ repo, generation: previous.generation });
        continue;
      }
      const generation = (previous?.generation ?? 0) + 1;
      const kept = new Map(previous?.documents.map((document) => [document.slug, document.body]));
      this.stores.set(`${input.spaceId}:${repo}`, {
        spaceId: input.spaceId,
        repo,
        generation,
        intentId: input.intentId,
        executionId: input.executionId,
        stageInstanceId: input.stageInstanceId,
        documents: focused.documents.map((document) => ({
          slug: document.slug,
          body: document.changed ? document.body : (kept.get(document.slug) ?? document.body),
        })),
      });
      this.staged.delete(key);
      published.push({ repo, generation });
    }
    return published;
  }
}

class MemoryArtifacts implements ArtifactStore {
  rows: Artifact[] = [];

  async write(input: ArtifactWrite): Promise<Artifact> {
    const write = artifactWriteSchema.parse(input);
    const version = this.rows.filter((row) => row.sessionId === write.sessionId && row.stage === write.stage).length + 1;
    this.rows = this.rows.map((row) =>
      row.sessionId === write.sessionId && row.stage === write.stage && row.supersededAt === null
        ? { ...row, supersededAt: "2026-11-11T00:00:01.000Z" }
        : row,
    );
    const artifact = artifactSchema.parse({
      id: randomUUID(),
      sessionId: write.sessionId,
      stage: write.stage,
      version,
      body: write.body,
      executionId: write.executionId,
      stageInstanceId: write.stageInstanceId,
      createdAt: "2026-11-11T00:00:02.000Z",
      supersededAt: null,
      artifactType: write.artifactType ?? null,
      title: write.title ?? null,
      props: write.props ?? {},
    });
    this.rows.push(artifact);
    return artifact;
  }

  async get(id: string): Promise<Artifact | undefined> {
    return this.rows.find((row) => row.id === id);
  }

  async currentByStage(sessionId: string, stage: string): Promise<Artifact | undefined> {
    return this.rows.find((row) => row.sessionId === sessionId && row.stage === stage && row.supersededAt === null);
  }

  async listCurrent(sessionId: string, artifactType?: string): Promise<Artifact[]> {
    return this.rows.filter(
      (row) =>
        row.sessionId === sessionId &&
        row.supersededAt === null &&
        (artifactType === undefined || row.artifactType === artifactType),
    );
  }
}

class MemoryGraph implements Graph {
  projected: Artifact[] = [];
  sections: GraphSection[] = [];
  items: GraphItem[] = [];
  edges: GraphEdge[] = [];
  links: GraphLink[] = [];

  constructor(private readonly artifacts: MemoryArtifacts) {}

  async migrate(): Promise<void> {}

  async check(body: string): Promise<void> {
    if (body.includes("requirements: [")) throw new Error("Invalid structured block: bad yaml");
  }

  async project(artifact: Artifact): Promise<GraphProjection> {
    this.projected.push(artifact);
    return { sections: 0, items: 0, edges: this.edges.length };
  }

  async current(intentId: string): Promise<GraphCurrent> {
    return { intentId, sections: this.sections, items: this.items, edges: this.edges };
  }

  async link(input: GraphLink): Promise<void> {
    const link = graphLinkSchema.parse(input);
    const from = await this.artifacts.currentByStage(link.intentId, link.fromStage);
    const to = await this.artifacts.currentByStage(link.intentId, link.toStage);
    if (!from) throw new Error(`Unknown artifact ${link.fromStage}`);
    if (!to) throw new Error(`Unknown artifact ${link.toStage}`);
    this.links.push(link);
    this.edges.push({
      source: { kind: "artifact", type: "artifact", slug: from.id },
      label: link.edge,
      target: { kind: "artifact", type: "artifact", slug: to.id },
    });
  }
}
