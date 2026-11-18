import {
  businessEdgeLabels,
  codekbRepoSchema,
  codekbSlugSchema,
  diaryStageIdSchema,
  knowledgePathSchema,
  learningHeadingSchema,
  learningTextSchema,
  askQuestionsSchema,
  type AskedQuestion,
  type StageQuestion,
  memoryFileSchema,
  memoryWriteFileSchema,
  type Artifact,
  type ArtifactStore,
  type BusinessEdgeLabel,
  type Codekb,
  type CodekbSlug,
  type DomainKnowledge,
  type Graph,
  type Memory,
  type MemoryFile,
  type MemoryWriteFile,
} from "@caidlc/core";
import { coverageReport } from "./coverage.js";
import { GraphWriteError } from "./errors.js";

export type McpScope = {
  intentId: string;
  executionId: string;
  stageInstanceId: string;
  stageId: string;
  /** Null when the run opened before a space was stored. */
  spaceId: string | null;
  /** Scope frontmatter. Absent or false hides the learning proposal. */
  learnings?: boolean;
};

export type ToolResult = {
  content: [{ type: "text"; text: string }];
  isError?: boolean;
};

export type ToolHandler = (args: Record<string, unknown>) => Promise<ToolResult>;

const READ_TOOLS = [
  "get_artifact",
  "lookup_artifacts",
  "get_intent_graph",
  "get_artifact_neighbors",
  "get_artifact_toc",
  "get_section",
  "get_items",
  "search_graph",
  "get_coverage",
] as const;

const WRITE_TOOLS = ["create_artifact", "update_artifact", "link_artifacts"] as const;

const CODEKB_READ_TOOLS = ["list_codekb", "get_codekb"] as const;

const CODEKB_WRITE_TOOLS = ["stage_codekb_artifact"] as const;

const KNOWLEDGE_READ_TOOLS = ["list_domain_knowledge", "get_domain_knowledge"] as const;

const KNOWLEDGE_WRITE_TOOLS = ["record_domain_knowledge"] as const;

const MEMORY_READ_TOOLS = ["list_memory", "get_memory", "list_stage_diaries", "get_stage_diary"] as const;

const MEMORY_WRITE_TOOLS = ["record_memory", "record_stage_diary"] as const;

const LEARNING_WRITE_TOOLS = ["propose_learning"] as const;

const QUESTION_TOOLS = ["ask_question"] as const;

const HTML_ARTIFACT_TYPES = new Set(["wireframes", "user-flow", "mockups"]);

const RESERVED_PROPS = new Set([
  "id",
  "artifact_type",
  "project_id",
  "intent_id",
  "created_by_execution_id",
  "created_by_stage_instance_id",
  "updated_by_stage_instance_id",
  "section_index",
  "unit_slug",
  "stage_attempt",
  "artifact_logical_key",
  "artifact_aliases",
  "generation",
  "collaboration_epoch",
  "edit_revision",
  "version_count",
  "created_at",
  "updated_at",
  "superseded_at",
  "superseded_by",
  "stale_since",
  "stale_reason",
  "edited_by",
  "edited_by_name",
  "edited_at",
  "edit_origin",
  "edit_ref",
  "verified_by",
  "verified_by_name",
  "verified_at",
  "verify_note",
]);

/** Records a stage's questions for the person. Present only for an author whose CLI can be resumed. */
export type QuestionAsker = {
  ask(questions: readonly AskedQuestion[]): Promise<StageQuestion[]>;
};

type Deps = {
  artifacts: ArtifactStore;
  graph: Graph;
  scope: McpScope;
  codekb?: Codekb;
  knowledge?: DomainKnowledge;
  memory?: Memory;
  questions?: QuestionAsker;
};

/** Tool names for one role. Reader omits every write. Space stores add their tools only when open. */
export function toolNames(
  role: "reader" | "author",
  options?: { codekb?: boolean; knowledge?: boolean; memory?: boolean; learnings?: boolean; questions?: boolean },
): readonly string[] {
  const reads = [
    ...READ_TOOLS,
    ...(options?.codekb ? CODEKB_READ_TOOLS : []),
    ...(options?.knowledge ? KNOWLEDGE_READ_TOOLS : []),
    ...(options?.memory ? MEMORY_READ_TOOLS : []),
  ];
  if (role === "reader") return reads;
  const writes = [
    ...WRITE_TOOLS,
    ...(options?.codekb ? CODEKB_WRITE_TOOLS : []),
    ...(options?.knowledge ? KNOWLEDGE_WRITE_TOOLS : []),
    ...(options?.memory ? MEMORY_WRITE_TOOLS : []),
    ...(options?.memory && options.learnings ? LEARNING_WRITE_TOOLS : []),
    ...(options?.questions ? QUESTION_TOOLS : []),
  ];
  return [...reads, ...writes];
}

/** Plain handlers. The stdio server registers the same functions. */
export function buildToolHandlers(deps: Deps): Record<string, ToolHandler> {
  const call = (fn: (args: Record<string, unknown>) => Promise<unknown>): ToolHandler => {
    return (args) => run(() => fn(args));
  };
  return {
    get_artifact: call((args) => getArtifact(deps, args)),
    lookup_artifacts: call((args) => lookupArtifacts(deps, args)),
    get_intent_graph: call(() => intentGraph(deps)),
    get_artifact_neighbors: call((args) => neighbors(deps, args)),
    get_artifact_toc: call((args) => artifactToc(deps, args)),
    get_section: call((args) => section(deps, args)),
    get_items: call((args) => items(deps, args)),
    search_graph: call((args) => searchGraph(deps, args)),
    get_coverage: call((args) => coverage(deps, args)),
    create_artifact: call((args) => createArtifact(deps, args)),
    update_artifact: call((args) => updateArtifact(deps, args)),
    link_artifacts: call((args) => linkArtifacts(deps, args)),
    ...(deps.codekb
      ? {
          list_codekb: call(() => listCodekb(deps)),
          get_codekb: call((args) => getCodekb(deps, args)),
          stage_codekb_artifact: call((args) => stageCodekb(deps, args)),
        }
      : {}),
    ...(deps.knowledge
      ? {
          list_domain_knowledge: call(() => listKnowledge(deps)),
          get_domain_knowledge: call((args) => getKnowledge(deps, args)),
          record_domain_knowledge: call((args) => recordKnowledge(deps, args)),
        }
      : {}),
    ...(deps.memory
      ? {
          list_memory: call(() => listMemory(deps)),
          get_memory: call((args) => getMemory(deps, args)),
          record_memory: call((args) => recordMemory(deps, args)),
          list_stage_diaries: call(() => listDiaries(deps)),
          get_stage_diary: call((args) => getDiary(deps, args)),
          record_stage_diary: call((args) => recordDiary(deps, args)),
          ...(deps.scope.learnings === true
            ? { propose_learning: call((args) => proposeLearning(deps, args)) }
            : {}),
          ...(deps.questions ? { ask_question: call((args) => askQuestion(deps, args)) } : {}),
        }
      : {}),
  };
}

async function listMemory(deps: Deps): Promise<unknown> {
  if (!deps.memory || !deps.scope.spaceId) return [];
  return deps.memory.list(deps.scope.spaceId);
}

async function getMemory(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.memory || !deps.scope.spaceId) return null;
  const document = await deps.memory.get(deps.scope.spaceId, assertMemoryFile(args.file));
  if (!document) return null;
  return {
    file: document.file,
    content: document.body,
    intentId: document.intentId,
    executionId: document.executionId,
    stageInstanceId: document.stageInstanceId,
  };
}

async function recordMemory(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.memory) throw new Error("memory rejected: the store is not open");
  if (!deps.scope.spaceId) throw new Error("memory rejected: this run has no space");
  const file = assertMemoryWriteFile(args.file);
  const body = assertMemoryContent(args.content);
  await deps.memory.record({
    spaceId: deps.scope.spaceId,
    file,
    body,
    intentId: deps.scope.intentId,
    executionId: deps.scope.executionId,
    stageInstanceId: deps.scope.stageInstanceId,
  });
  return { file };
}

async function listDiaries(deps: Deps): Promise<unknown> {
  if (!deps.memory) return [];
  return deps.memory.listDiaries(deps.scope.intentId);
}

async function getDiary(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.memory) return null;
  const diary = await deps.memory.getDiary(deps.scope.intentId, assertDiaryStage(args.stageId));
  if (!diary) return null;
  return {
    stageId: diary.stageId,
    content: diary.body,
    executionId: diary.executionId,
    stageInstanceId: diary.stageInstanceId,
  };
}

async function askQuestion(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.questions) throw new Error("Questions are not open for this stage");
  const parsed = askQuestionsSchema.parse(args);
  const recorded = await deps.questions.ask(parsed.questions);
  return {
    round: recorded[0]?.round ?? 1,
    questions: recorded.map((question) => ({ id: question.questionId, text: question.text })),
    next: "Recorded. End your reply now with one line saying you are waiting for answers. The engine parks this stage and resumes this conversation with the person's answers.",
  };
}

async function proposeLearning(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.memory) throw new Error("learning rejected: the store is not open");
  if (!deps.scope.spaceId) throw new Error("learning rejected: this run has no space");
  if (deps.scope.learnings !== true) throw new Error("Learnings are off for this scope");
  const text = learningTextSchema.parse(args.text);
  const heading = args.heading === undefined ? "Corrections" : learningHeadingSchema.parse(args.heading);
  const candidate = await deps.memory.proposeLearning({
    executionId: deps.scope.executionId,
    stageInstanceId: deps.scope.stageInstanceId,
    stageId: diaryStageIdSchema.parse(deps.scope.stageId),
    text,
    heading,
  });
  return { candidateId: candidate.candidateId, heading: candidate.heading };
}

async function recordDiary(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.memory) throw new Error("stage diary rejected: the store is not open");
  const stageId = assertDiaryStage(deps.scope.stageId);
  const body = assertDiaryContent(args.content);
  await deps.memory.recordDiary({
    intentId: deps.scope.intentId,
    stageId,
    body,
    executionId: deps.scope.executionId,
    stageInstanceId: deps.scope.stageInstanceId,
  });
  return { stageId };
}

async function listKnowledge(deps: Deps): Promise<unknown> {
  if (!deps.knowledge || !deps.scope.spaceId) return [];
  return deps.knowledge.list(deps.scope.spaceId);
}

async function getKnowledge(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.knowledge || !deps.scope.spaceId) return null;
  const document = await deps.knowledge.get(deps.scope.spaceId, assertKnowledgePath(args.path));
  if (!document) return null;
  return {
    path: document.path,
    content: document.body,
    intentId: document.intentId,
    executionId: document.executionId,
    stageInstanceId: document.stageInstanceId,
  };
}

async function recordKnowledge(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.knowledge) throw new Error("domain knowledge rejected: the store is not open");
  if (!deps.scope.spaceId) throw new Error("domain knowledge rejected: this run has no space");
  const path = assertKnowledgePath(args.path);
  const body = assertKnowledgeContent(args.content);
  await deps.knowledge.record({
    spaceId: deps.scope.spaceId,
    path,
    body,
    intentId: deps.scope.intentId,
    executionId: deps.scope.executionId,
    stageInstanceId: deps.scope.stageInstanceId,
  });
  return { path };
}

async function listCodekb(deps: Deps): Promise<unknown> {
  if (!deps.codekb || !deps.scope.spaceId) return [];
  return deps.codekb.list(deps.scope.spaceId);
}

async function getCodekb(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.codekb || !deps.scope.spaceId) return null;
  const store = await deps.codekb.get(deps.scope.spaceId, assertRepo(args.repo));
  if (!store) return null;
  return {
    repo: store.repo,
    generation: store.generation,
    intentId: store.intentId,
    executionId: store.executionId,
    stageInstanceId: store.stageInstanceId,
    documents: store.documents.map((document) => ({ slug: document.slug, content: document.body })),
  };
}

async function stageCodekb(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  if (!deps.codekb) throw new Error("code knowledge base rejected: the store is not open");
  if (deps.scope.stageId !== "reverse-engineering") {
    throw new Error("code knowledge base rejected: only reverse engineering can stage it");
  }
  if (!deps.scope.spaceId) throw new Error("code knowledge base rejected: this run has no space");
  const repo = assertRepo(args.repo);
  const slug = assertSlug(args.slug);
  const body = assertContent(args.content);
  await deps.codekb.stage({ intentId: deps.scope.intentId, repo, slug, body });
  return { repo, slug };
}

async function getArtifact(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const artifact = await deps.artifacts.currentByStage(deps.scope.intentId, assertId(args.id));
  if (!artifact) return null;
  const mode = args.mode === "summary" || args.mode === "toc" ? args.mode : "full";
  if (mode === "summary") return compact(artifact);
  if (mode === "toc") return { ...compact(artifact), headings: headingsOf(artifact.body) };
  return { ...compact(artifact), content: artifact.body };
}

async function lookupArtifacts(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const rows = await deps.artifacts.listCurrent(deps.scope.intentId, assertArtifactType(args.artifactType));
  return rows.filter((row) => row.artifactType !== null).map((row) => compact(row));
}

async function intentGraph(deps: Deps): Promise<unknown> {
  const rows = await deps.artifacts.listCurrent(deps.scope.intentId);
  return rows.filter((row) => row.artifactType !== null).map((row) => compact(row));
}

async function neighbors(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const edge = typeof args.edge === "string" ? args.edge : undefined;
  if (edge !== undefined) assertBusiness(edge);
  const direction = args.direction === "in" || args.direction === "out" ? args.direction : "both";
  const artifact = await deps.artifacts.currentByStage(deps.scope.intentId, assertId(args.id));
  if (!artifact) return [];
  const rows = await deps.artifacts.listCurrent(deps.scope.intentId);
  const byUuid = new Map(rows.map((row) => [row.id, row]));
  const current = await deps.graph.current(deps.scope.intentId);
  const found = new Map<string, Artifact>();
  for (const graphEdge of current.edges) {
    if (graphEdge.source.kind !== "artifact" || graphEdge.target.kind !== "artifact") continue;
    if (edge !== undefined && graphEdge.label !== edge) continue;
    const outgoing = graphEdge.source.slug === artifact.id && direction !== "in";
    const incoming = graphEdge.target.slug === artifact.id && direction !== "out";
    if (outgoing) addNeighbor(found, byUuid, graphEdge.target.slug);
    if (incoming) addNeighbor(found, byUuid, graphEdge.source.slug);
  }
  return [...found.values()].map((row) => compact(row));
}

async function artifactToc(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const artifact = await deps.artifacts.currentByStage(deps.scope.intentId, assertId(args.id));
  if (!artifact) return [];
  const current = await deps.graph.current(deps.scope.intentId);
  return current.sections
    .filter((section) => section.artifactId === artifact.id)
    .sort((left, right) => left.ordinal - right.ordinal)
    .map((section) => ({
      heading: section.heading,
      slug: section.slug,
      order: section.ordinal,
      level: section.level,
      contentLength: Buffer.byteLength(section.content, "utf8"),
    }));
}

async function section(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const artifact = await deps.artifacts.currentByStage(deps.scope.intentId, assertId(args.artifactId));
  if (!artifact) return null;
  const heading = typeof args.heading === "string" ? args.heading : undefined;
  const slug = typeof args.slug === "string" ? args.slug : undefined;
  const current = await deps.graph.current(deps.scope.intentId);
  const found = current.sections
    .filter((entry) => entry.artifactId === artifact.id)
    .filter((entry) => (heading === undefined || entry.heading === heading) && (slug === undefined || entry.slug === slug))
    .sort((left, right) => left.ordinal - right.ordinal)[0];
  if (!found) return null;
  return {
    artifactId: artifact.stage,
    heading: found.heading,
    slug: found.slug,
    level: found.level,
    order: found.ordinal,
    content: found.content,
    contentLength: Buffer.byteLength(found.content, "utf8"),
  };
}

async function items(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const label = typeof args.itemType === "string" ? args.itemType : undefined;
  const artifactType = typeof args.artifactType === "string" ? args.artifactType : undefined;
  const limit = bounded(args.limit, 100, 500);
  const rows = await deps.artifacts.listCurrent(deps.scope.intentId);
  const byUuid = new Map(rows.map((row) => [row.id, row]));
  const current = await deps.graph.current(deps.scope.intentId);
  const found = [];
  for (const item of current.items) {
    if (label !== undefined && item.label !== label) continue;
    const parent = byUuid.get(item.artifactId);
    if (!parent) continue;
    if (artifactType !== undefined && parent.artifactType !== artifactType) continue;
    found.push({
      slug: item.slug,
      label: item.label,
      title: item.title,
      props: item.props,
      artifactId: parent.stage,
      artifactType: parent.artifactType,
    });
    if (found.length >= limit) break;
  }
  return found;
}

async function searchGraph(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const query = typeof args.query === "string" ? args.query : "";
  if (query.trim().length === 0) throw new Error("query is required");
  const artifactType = typeof args.artifactType === "string" ? args.artifactType : undefined;
  const limit = bounded(args.limit, 25, 100);
  const needle = query.toLowerCase();
  const rows = (await deps.artifacts.listCurrent(deps.scope.intentId)).filter(
    (row) => row.artifactType !== null && (artifactType === undefined || row.artifactType === artifactType),
  );
  const found = [];
  for (const row of rows) {
    const text = `${row.title ?? ""}\n${row.body}\n${row.artifactType ?? ""}`;
    if (!text.toLowerCase().includes(needle)) continue;
    found.push({ ...compact(row), snippet: snippetFor(text, query) });
    if (found.length >= limit) break;
  }
  return found;
}

async function coverage(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const unitSlug = typeof args.unitSlug === "string" ? args.unitSlug : undefined;
  const current = await deps.graph.current(deps.scope.intentId);
  return coverageReport(current.items, unitSlug);
}

async function createArtifact(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const artifactType = assertArtifactType(args.artifactType);
  const id = assertId(args.id);
  const title = typeof args.title === "string" ? args.title : null;
  const content = typeof args.content === "string" ? args.content : "";
  const props = sanitizeProps(readProps(args.props));
  delete props.content;
  delete props.title;
  await acceptDocument(deps.graph, artifactType, content);
  const written = await deps.artifacts.write({
    sessionId: deps.scope.intentId,
    stage: id,
    body: content,
    executionId: deps.scope.executionId,
    stageInstanceId: deps.scope.stageInstanceId,
    artifactType,
    title,
    props,
  });
  await deps.graph.project(written);
  const applied: { toId: string; edge: BusinessEdgeLabel }[] = [];
  for (const link of readLinks(args.links)) {
    const edge = assertBusiness(link.edge);
    await recordLink(deps, { fromStage: id, toStage: assertId(link.toId), edge });
    applied.push({ toId: link.toId, edge });
  }
  return { id, artifactType, created_at: written.createdAt, links: applied };
}

async function updateArtifact(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const id = assertId(args.id);
  const current = await deps.artifacts.currentByStage(deps.scope.intentId, id);
  if (!current?.artifactType) throw new GraphWriteError(`Unknown artifact ${id}`);
  const clean = sanitizeProps(readProps(args.props));
  let body = current.body;
  let title = current.title;
  if (Object.hasOwn(clean, "content")) {
    body = clean.content ?? body;
    delete clean.content;
  }
  if (Object.hasOwn(clean, "title")) {
    title = clean.title ?? title;
    delete clean.title;
  }
  await acceptDocument(deps.graph, current.artifactType, body);
  const written = await deps.artifacts.write({
    sessionId: deps.scope.intentId,
    stage: id,
    body,
    executionId: deps.scope.executionId,
    stageInstanceId: deps.scope.stageInstanceId,
    artifactType: current.artifactType,
    title,
    props: { ...current.props, ...clean },
  });
  await deps.graph.project(written);
  return { id, artifactType: written.artifactType, created_at: written.createdAt };
}

async function linkArtifacts(deps: Deps, args: Record<string, unknown>): Promise<unknown> {
  const fromId = assertId(args.fromId);
  const toId = assertId(args.toId);
  const edge = assertBusiness(typeof args.edge === "string" ? args.edge : "");
  await recordLink(deps, { fromStage: fromId, toStage: toId, edge });
  return { fromId, toId, edge };
}

async function recordLink(
  deps: Deps,
  input: { fromStage: string; toStage: string; edge: BusinessEdgeLabel },
): Promise<void> {
  try {
    await deps.graph.link({ intentId: deps.scope.intentId, ...input });
  } catch (error) {
    if (error instanceof GraphWriteError) throw error;
    throw new GraphWriteError(error instanceof Error ? error.message : "link failed");
  }
}

async function acceptDocument(graph: Graph, artifactType: string, content: string): Promise<void> {
  const refusal = htmlRefusal(artifactType, content);
  if (refusal) throw new GraphWriteError(refusal);
  try {
    await graph.check(content);
  } catch (error) {
    if (error instanceof GraphWriteError) throw error;
    throw new GraphWriteError(error instanceof Error ? error.message : "invalid document");
  }
}

function htmlRefusal(artifactType: string, content: string): string | undefined {
  if (HTML_ARTIFACT_TYPES.has(artifactType)) return undefined;
  const start = content.trimStart().toLowerCase();
  if (start.startsWith("<!doctype html") || start.startsWith("<html")) {
    return `Artifact type \`${artifactType}\` must be markdown. HTML is accepted only for wireframes, user-flow, mockups.`;
  }
  return undefined;
}

function compact(artifact: Artifact): Record<string, unknown> {
  return {
    id: artifact.stage,
    artifactType: artifact.artifactType,
    title: artifact.title,
    props: artifact.props,
    version: artifact.version,
    contentLength: Buffer.byteLength(artifact.body, "utf8"),
  };
}

function headingsOf(body: string): { level: number; heading: string; line: number }[] {
  const headings: { level: number; heading: string; line: number }[] = [];
  body.split(/\r?\n/).forEach((line, index) => {
    const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
    if (!match?.[1] || !match[2]) return;
    headings.push({ level: match[1].length, heading: match[2], line: index + 1 });
  });
  return headings;
}

function snippetFor(text: string, needle: string, radius = 180): string {
  const at = text.toLowerCase().indexOf(needle.toLowerCase());
  if (at < 0) return text.slice(0, radius * 2).trim();
  const start = Math.max(0, at - radius);
  const end = Math.min(text.length, at + needle.length + radius);
  const slice = text.slice(start, end).trim();
  return `${start > 0 ? "..." : ""}${slice}${end < text.length ? "..." : ""}`;
}

function addNeighbor(found: Map<string, Artifact>, byUuid: Map<string, Artifact>, artifactUuid: string): void {
  const artifact = byUuid.get(artifactUuid);
  if (artifact) found.set(artifact.stage, artifact);
}

function sanitizeProps(properties: Record<string, unknown>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries(properties)) {
    if (RESERVED_PROPS.has(key) || value === undefined || value === null) continue;
    clean[key] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return clean;
}

function readProps(value: unknown): Record<string, unknown> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new GraphWriteError("props must be an object");
  }
  return value as Record<string, unknown>;
}

function readLinks(value: unknown): { toId: string; edge: string }[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new GraphWriteError("links must be a list");
  return value.map((entry) => {
    if (!entry || typeof entry !== "object") throw new GraphWriteError("links must name an artifact and an edge");
    const record = entry as Record<string, unknown>;
    return {
      toId: typeof record.toId === "string" ? record.toId : "",
      edge: typeof record.edge === "string" ? record.edge : "",
    };
  });
}

function assertId(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new GraphWriteError("artifact id is required");
  return value;
}

function assertKnowledgePath(value: unknown): string {
  const parsed = knowledgePathSchema.safeParse(value);
  if (!parsed.success) throw new Error("domain knowledge rejected: path must be a markdown file inside the space");
  return parsed.data;
}

function assertKnowledgeContent(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("domain knowledge rejected: content is required");
  }
  return value;
}

function assertMemoryFile(value: unknown): MemoryFile {
  const parsed = memoryFileSchema.safeParse(value);
  if (!parsed.success) throw new Error("memory rejected: file must be org.md, team.md, or project.md");
  return parsed.data;
}

function assertMemoryWriteFile(value: unknown): MemoryWriteFile {
  if (value === "org.md") throw new Error("memory rejected: org.md is the framework default");
  const parsed = memoryWriteFileSchema.safeParse(value);
  if (!parsed.success) throw new Error("memory rejected: file must be team.md or project.md");
  return parsed.data;
}

function assertMemoryContent(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("memory rejected: content is required");
  }
  return value;
}

function assertDiaryStage(value: unknown): string {
  const parsed = diaryStageIdSchema.safeParse(value);
  if (!parsed.success) throw new Error("stage diary rejected: stage id is invalid");
  return parsed.data;
}

function assertDiaryContent(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("stage diary rejected: content is required");
  }
  return value;
}

function assertRepo(value: unknown): string {
  const parsed = codekbRepoSchema.safeParse(value);
  if (!parsed.success) throw new Error("code knowledge base rejected: repository name is invalid");
  return parsed.data;
}

function assertSlug(value: unknown): CodekbSlug {
  const parsed = codekbSlugSchema.safeParse(value);
  if (!parsed.success) throw new Error("code knowledge base rejected: slug is not one of the nine documents");
  return parsed.data;
}

function assertContent(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error("code knowledge base rejected: content is required");
  }
  return value;
}

function assertArtifactType(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) throw new GraphWriteError("artifactType is required");
  return value;
}

function assertBusiness(edge: string): BusinessEdgeLabel {
  if (!(businessEdgeLabels as readonly string[]).includes(edge)) {
    throw new GraphWriteError(
      `edge "${edge}" is not an allowed business edge (${businessEdgeLabels.join(", ")})`,
    );
  }
  return edge as BusinessEdgeLabel;
}

function bounded(value: unknown, fallback: number, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value)) return fallback;
  return Math.min(max, Math.max(1, value));
}

async function run(fn: () => Promise<unknown>): Promise<ToolResult> {
  try {
    return ok(await fn());
  } catch (error) {
    if (error instanceof GraphWriteError) return fail(`graph write rejected: ${error.message}`);
    return fail(error instanceof Error ? error.message : "graph tool failed");
  }
}

function ok(data: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
}

function fail(message: string): ToolResult {
  return { content: [{ type: "text", text: message }], isError: true };
}
