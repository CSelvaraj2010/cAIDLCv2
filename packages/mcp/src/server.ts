import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createMcpHandler, McpServer, type AuthInfo } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import {
  businessEdgeLabels,
  codekbSlugs,
  diaryHeadings,
  learningHeadings,
  memoryFiles,
  memoryWriteFiles,
  type ArtifactStore,
  type Codekb,
  type DomainKnowledge,
  type Graph,
  type Memory,
} from "@caidlc/core";
import * as z from "zod/v4";
import { buildToolHandlers, toolNames, type McpScope, type QuestionAsker, type ToolHandler } from "./handlers.js";

const maxBodyBytes = 4 * 1024 * 1024;
const hopHeaders = new Set(["connection", "keep-alive", "transfer-encoding", "content-length"]);

const edges = z.enum(businessEdgeLabels);

const readAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const writeAnnotations = {
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
} as const;

const linkAnnotations = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

type ToolSpec = {
  title: string;
  description: string;
  inputSchema: z.ZodObject;
  annotations: {
    readOnlyHint: boolean;
    destructiveHint: boolean;
    idempotentHint: boolean;
    openWorldHint: boolean;
  };
};

const toolSpecs: Record<string, ToolSpec> = {
  get_artifact: {
    title: "Get Artifact",
    description:
      'Fetch one business artifact by id. Use mode "toc" or "summary" to avoid loading full markdown unless needed.',
    inputSchema: z.strictObject({
      id: z.string().min(1).describe("Artifact id in this intent"),
      mode: z.enum(["full", "summary", "toc"]).optional().describe('full returns the body. summary and toc do not'),
    }),
    annotations: readAnnotations,
  },
  lookup_artifacts: {
    title: "Lookup Artifacts",
    description: "List existing artifacts of a given type in this intent as compact metadata, without full markdown.",
    inputSchema: z.strictObject({
      artifactType: z.string().min(1).describe('Methodology artifact name, for example "requirements-analysis"'),
    }),
    annotations: readAnnotations,
  },
  get_intent_graph: {
    title: "Get Intent Graph",
    description: "Snapshot every business artifact in this intent (id, type, title) as compact metadata.",
    inputSchema: z.strictObject({}),
    annotations: readAnnotations,
  },
  get_artifact_neighbors: {
    title: "Get Artifact Neighbors",
    description:
      "Artifacts directly linked to a given artifact, optionally by edge and direction. Returns compact metadata, not full markdown.",
    inputSchema: z.strictObject({
      id: z.string().min(1).describe("Artifact id"),
      edge: edges.optional().describe("Limit to one business edge"),
      direction: z.enum(["in", "out", "both"]).optional().describe("Edge direction. Defaults to both"),
    }),
    annotations: readAnnotations,
  },
  get_artifact_toc: {
    title: "Get Artifact TOC",
    description: "List derived markdown sections for one artifact (heading, slug, order, level, content length).",
    inputSchema: z.strictObject({
      id: z.string().min(1).describe("Artifact id"),
    }),
    annotations: readAnnotations,
  },
  get_section: {
    title: "Get Section",
    description: "Fetch one derived markdown section by artifact id and heading or slug, including its content.",
    inputSchema: z.strictObject({
      artifactId: z.string().min(1).describe("Artifact id"),
      heading: z.string().optional().describe("Section heading"),
      slug: z.string().optional().describe("Section slug"),
    }),
    annotations: readAnnotations,
  },
  get_items: {
    title: "Get Items",
    description:
      "List derived typed items in this intent, optionally filtered by item label (Requirement, Story, Component) and artifact type.",
    inputSchema: z.strictObject({
      itemType: z.string().optional().describe("Item label, for example Requirement or Story"),
      artifactType: z.string().optional().describe("Parent artifact type"),
      limit: z.number().int().min(1).max(500).optional().describe("Maximum items. Defaults to 100"),
    }),
    annotations: readAnnotations,
  },
  search_graph: {
    title: "Search Graph",
    description:
      "Substring search across this intent's artifacts (title, content, and type), returning compact metadata and snippets.",
    inputSchema: z.strictObject({
      query: z.string().min(1).describe("Text to find"),
      artifactType: z.string().optional().describe("Limit to one artifact type"),
      limit: z.number().int().min(1).max(100).optional().describe("Maximum matches. Defaults to 25"),
    }),
    annotations: readAnnotations,
  },
  get_coverage: {
    title: "Get Coverage",
    description:
      "Coverage over the typed items: requirements uncovered by stories (including must-haves), stories unmapped to units, unknown references, and component cycles. Pass unitSlug for one lane's stories and contracts.",
    inputSchema: z.strictObject({
      unitSlug: z.string().optional().describe("Limit the unit view to one story-map unit"),
    }),
    annotations: readAnnotations,
  },
  create_artifact: {
    title: "Create Artifact",
    description:
      'Record a business artifact this stage produces. artifactType is the artifact name (for example "requirements-analysis"). Output not written through a tool is discarded.',
    inputSchema: z.strictObject({
      artifactType: z.string().min(1).describe("Artifact type name"),
      id: z.string().min(1).describe("Stable id, unique within this intent"),
      title: z.string().optional().describe("Short title"),
      content: z.string().optional().describe("Markdown body. Fenced YAML becomes typed items"),
      props: z.record(z.string(), z.string()).optional().describe("String properties. Provenance keys are dropped"),
      links: z
        .array(
          z.strictObject({
            toId: z.string().min(1).describe("Existing artifact id"),
            edge: edges.describe("Business edge"),
          }),
        )
        .optional()
        .describe("Edges to artifacts that already exist"),
    }),
    annotations: writeAnnotations,
  },
  update_artifact: {
    title: "Update Artifact",
    description: "Update mutable properties on an existing artifact. The id, type, and provenance stay as they are.",
    inputSchema: z.strictObject({
      id: z.string().min(1).describe("Artifact id"),
      props: z
        .record(z.string(), z.string())
        .describe('Keys to merge. "content" replaces the body and "title" replaces the title'),
    }),
    annotations: { ...writeAnnotations, idempotentHint: true },
  },
  link_artifacts: {
    title: "Link Artifacts",
    description: "Create a typed edge between two existing artifacts.",
    inputSchema: z.strictObject({
      fromId: z.string().min(1).describe("Source artifact id"),
      toId: z.string().min(1).describe("Target artifact id"),
      edge: edges.describe("Business edge"),
    }),
    annotations: linkAnnotations,
  },
  list_codekb: {
    title: "List Code Knowledge Bases",
    description: "List the repositories in this space that have a published code knowledge base. Bodies are not included.",
    inputSchema: z.strictObject({}),
    annotations: readAnnotations,
  },
  get_codekb: {
    title: "Get Code Knowledge Base",
    description:
      "Read the nine documents reverse engineering published for one repository in this space. Every intent in the space sees the same set.",
    inputSchema: z.strictObject({
      repo: z.string().min(1).describe("Repository name"),
    }),
    annotations: readAnnotations,
  },
  stage_codekb_artifact: {
    title: "Stage Code Knowledge Base Artifact",
    description:
      "Stage one of the nine reverse-engineering documents for later publication. This does not replace the shared code knowledge base. The nine slugs are business-overview, architecture, code-structure, api-documentation, component-inventory, technology-stack, dependencies, code-quality-assessment, and reverse-engineering-timestamp.",
    inputSchema: z.strictObject({
      repo: z.string().min(1).describe("Repository name"),
      slug: z.enum(codekbSlugs).describe("One of the nine document slugs"),
      content: z.string().min(1).describe("Markdown body"),
    }),
    annotations: { ...writeAnnotations, idempotentHint: true },
  },
  list_domain_knowledge: {
    title: "List Domain Knowledge",
    description: "List the markdown paths in this space's domain knowledge. Bodies are not included. The list starts empty.",
    inputSchema: z.strictObject({}),
    annotations: readAnnotations,
  },
  get_domain_knowledge: {
    title: "Get Domain Knowledge",
    description: "Read one domain-knowledge document by its path. Every intent in the space sees the same document.",
    inputSchema: z.strictObject({
      path: z.string().min(1).describe("Markdown path inside the space, for example aidlc-shared/glossary.md"),
    }),
    annotations: readAnnotations,
  },
  record_domain_knowledge: {
    title: "Record Domain Knowledge",
    description:
      "Replace one domain-knowledge document in this space. Other documents stay. This is not an intent artifact and it is not added to the intent graph.",
    inputSchema: z.strictObject({
      path: z.string().min(1).describe("Markdown path inside the space"),
      content: z.string().min(1).describe("Markdown body"),
    }),
    annotations: { ...writeAnnotations, idempotentHint: true },
  },
  list_memory: {
    title: "List Memory",
    description:
      "List this space's practice files in load order: org.md, team.md, project.md. Bodies are not included. org.md is the framework default. team.md and project.md start as empty practice files.",
    inputSchema: z.strictObject({}),
    annotations: readAnnotations,
  },
  get_memory: {
    title: "Get Memory",
    description: "Read one practice file. Every intent in the space sees the same file. The files are org.md, team.md, and project.md.",
    inputSchema: z.strictObject({
      file: z.enum(memoryFiles).describe("org.md, team.md, or project.md"),
    }),
    annotations: readAnnotations,
  },
  record_memory: {
    title: "Record Memory",
    description:
      "Replace team.md or project.md in this space. The other file stays. org.md is the framework default and cannot be replaced. This is not an intent artifact and it is not added to the intent graph.",
    inputSchema: z.strictObject({
      file: z.enum(memoryWriteFiles).describe("team.md or project.md"),
      content: z.string().min(1).describe("Markdown body"),
    }),
    annotations: { ...writeAnnotations, idempotentHint: true },
  },
  list_stage_diaries: {
    title: "List Stage Diaries",
    description: "List the stages of this intent that have a diary. Bodies are not included. Another intent's diaries are not listed.",
    inputSchema: z.strictObject({}),
    annotations: readAnnotations,
  },
  get_stage_diary: {
    title: "Get Stage Diary",
    description:
      "Read one stage's diary for this intent. The headings are Interpretations, Deviations, Tradeoffs, and Open questions. Another intent's diary is not returned.",
    inputSchema: z.strictObject({
      stageId: z.string().min(1).describe("Stage slug, for example requirements-analysis"),
    }),
    annotations: readAnnotations,
  },
  record_stage_diary: {
    title: "Record Stage Diary",
    description: `Replace this stage's diary for this intent. Other stages stay. Use the headings ${diaryHeadings.join(", ")}. This is not an intent artifact and it is not added to the intent graph.`,
    inputSchema: z.strictObject({
      content: z.string().min(1).describe("Markdown body"),
    }),
    annotations: { ...writeAnnotations, idempotentHint: true },
  },
  ask_question: {
    title: "Ask the Person",
    description:
      "Ask the person questions you cannot answer from the intent, the repository, or the documents, when the answer changes what you produce. Put every question of this round in one call, each with choices when there are clear options and your recommended answer. Then end your reply: the stage parks, and this conversation resumes with the answers. Do not ask about anything you can decide and record as an assumption.",
    inputSchema: z.strictObject({
      questions: z
        .array(
          z.strictObject({
            text: z.string().min(1).describe("The question, standing on its own"),
            choices: z.array(z.string().min(1)).max(8).optional().describe("Clear options, if any; the person can still answer in their own words"),
            recommended: z.string().optional().describe("Your answer if the person has no preference"),
            why: z.string().optional().describe("What the answer changes"),
          }),
        )
        .min(1)
        .max(10),
    }),
    annotations: { ...writeAnnotations, idempotentHint: false },
  },
  propose_learning: {
    title: "Propose Learning",
    description:
      "Record a correction the person stated, in their words, so the learnings question can ask whether to keep it. Do not call this for a diary note, a one-off fix, or words the person did not state.",
    inputSchema: z.strictObject({
      text: z.string().min(1).describe("The correction, in the person's words, as one line"),
      heading: z
        .enum(learningHeadings)
        .optional()
        .describe("Corrections, Testing Posture, or Forbidden. Omit for Corrections"),
    }),
    annotations: { ...writeAnnotations, idempotentHint: true },
  },
};

export type GraphHttpServer = {
  /** Loopback URL for a client on this host. A stage container uses the forwarder instead. */
  url: string;
  port: number;
  close: () => Promise<void>;
};

/**
 * One stage's graph tools over HTTP. The bearer is checked here because the
 * SDK does not read Authorization. The socket listens on every interface so
 * the stage-network forwarder can dial the Docker host gateway, and close()
 * drops it when the stage command finishes.
 */
export async function serveGraphHttp(input: {
  artifacts: ArtifactStore;
  graph: Graph;
  codekb?: Codekb;
  knowledge?: DomainKnowledge;
  memory?: Memory;
  questions?: QuestionAsker;
  scope: McpScope;
  role: "reader" | "author";
  token: string;
  audit?: McpAudit;
}): Promise<GraphHttpServer> {
  if (input.token.length < 16) {
    throw new Error("MCP bearer token is missing");
  }
  const handler = createMcpHandler(() => createGraphServer(input), { responseMode: "json" });
  const server = createServer((req, res) => {
    void handleHttp(req, res, handler, input.token, input.role);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "0.0.0.0", () => resolve());
    });
  } catch (error) {
    await handler.close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    await handler.close();
    throw new Error("MCP http server has no port");
  }
  const port = address.port;
  return {
    url: `http://127.0.0.1:${port}/`,
    port,
    close: async () => {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      await handler.close();
    },
  };
}

export async function serveGraphServer(input: {
  artifacts: ArtifactStore;
  graph: Graph;
  codekb?: Codekb;
  knowledge?: DomainKnowledge;
  memory?: Memory;
  scope: McpScope;
  role: "reader" | "author";
}): Promise<void> {
  // stdout is the MCP stream. Logs stay on stderr.
  console.error("caidlc graph mcp server running on stdio");
  await serveStdio(() => createGraphServer(input));
}

export function createGraphServer(input: {
  artifacts: ArtifactStore;
  graph: Graph;
  codekb?: Codekb;
  knowledge?: DomainKnowledge;
  memory?: Memory;
  questions?: QuestionAsker;
  scope: McpScope;
  role: "reader" | "author";
  audit?: McpAudit;
}): McpServer {
  const server = new McpServer({ name: "caidlc-graph", version: "0.0.0" });
  const handlers = buildToolHandlers(input);
  for (const name of toolNames(input.role, {
    codekb: input.codekb !== undefined,
    knowledge: input.knowledge !== undefined,
    memory: input.memory !== undefined,
    learnings: input.scope.learnings === true,
    questions: input.questions !== undefined && input.role === "author",
  })) {
    const spec = toolSpecs[name];
    const handler = handlers[name];
    if (!spec || !handler) throw new Error(`Missing MCP tool ${name}`);
    register(server, name, spec, handler, input.audit);
  }
  return server;
}

/** One tool call an agent made, for the Audit tab (slice 22). Never holds what was written. */
export type McpCall = { tool: string; target: string | null; ok: boolean; ms: number };

export type McpAudit = (call: McpCall) => void | Promise<void>;

const TARGET_KEYS = ["id", "artifactId", "slug", "stage", "artifactType", "path", "file", "query", "itemType"] as const;

/** What a call was about: the first id-like argument, shortened. Bodies and content never leave here. */
export function auditTarget(args: Record<string, unknown>): string | null {
  for (const key of TARGET_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value.trim()) {
      const text = value.trim().replace(/\s+/g, " ");
      return `${key}=${text.length > 120 ? `${text.slice(0, 117)}...` : text}`;
    }
  }
  return null;
}

function register(server: McpServer, name: string, spec: ToolSpec, handler: ToolHandler, audit?: McpAudit): void {
  server.registerTool(name, spec, async (args) => {
    const started = Date.now();
    let ok = false;
    try {
      const result = await handler(args as Record<string, unknown>);
      ok = !(result as { isError?: boolean }).isError;
      return result;
    } finally {
      if (audit) {
        try {
          await audit({ tool: name, target: auditTarget(args as Record<string, unknown>), ok, ms: Date.now() - started });
        } catch {
          // Auditing never fails the agent's call.
        }
      }
    }
  });
}

class BodyTooLarge extends Error {}

async function handleHttp(
  req: IncomingMessage,
  res: ServerResponse,
  handler: {
    fetch: (request: Request, options?: { authInfo?: AuthInfo }) => Promise<Response>;
  },
  token: string,
  role: "reader" | "author",
): Promise<void> {
  try {
    if (!bearerOk(req.headers.authorization, token)) {
      res.writeHead(401);
      res.end();
      return;
    }
    const request = await toWebRequest(req);
    const response = await handler.fetch(request, {
      authInfo: { token, clientId: "stage", scopes: [role] },
    });
    await writeWeb(res, response);
  } catch (error) {
    if (error instanceof BodyTooLarge) {
      if (!res.headersSent) {
        res.writeHead(413);
        res.end();
      }
      return;
    }
    const message = error instanceof Error ? error.message : "mcp http request failed";
    console.error(message.replaceAll(token, "[redacted]").replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]").slice(0, 500));
    if (!res.headersSent) {
      res.writeHead(500);
      res.end();
    } else {
      res.end();
    }
  }
}

function bearerOk(header: string | string[] | undefined, token: string): boolean {
  if (typeof header !== "string" || !header.startsWith("Bearer ")) return false;
  const presented = Buffer.from(header.slice("Bearer ".length));
  const expected = Buffer.from(token);
  if (presented.length !== expected.length || presented.length === 0) return false;
  return timingSafeEqual(presented, expected);
}

async function toWebRequest(req: IncomingMessage): Promise<Request> {
  const host = req.headers.host ?? "127.0.0.1";
  const url = new URL(req.url ?? "/", `http://${host}`);
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (value === undefined || hopHeaders.has(key)) continue;
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else {
      headers.set(key, value);
    }
  }
  const method = req.method ?? "GET";
  const hasBody = method !== "GET" && method !== "HEAD";
  const body = hasBody ? await readBody(req) : undefined;
  return new Request(url, { method, headers, body });
}

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBodyBytes) {
      req.destroy();
      throw new BodyTooLarge();
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

async function writeWeb(res: ServerResponse, response: Response): Promise<void> {
  const outgoing: Record<string, string | string[]> = {};
  response.headers.forEach((value, key) => {
    const existing = outgoing[key];
    if (existing === undefined) outgoing[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else outgoing[key] = [existing, value];
  });
  res.writeHead(response.status, outgoing);
  if (!response.body) {
    res.end();
    return;
  }
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
  } finally {
    res.end();
  }
}
