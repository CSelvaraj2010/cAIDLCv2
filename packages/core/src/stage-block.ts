import { z } from "zod";
import type { BlockType } from "./catalog.js";

/**
 * Blocks from scratch and the stage editor (slice 49, as the sample's library: "create a block from scratch" and
 * the "full stage editor"). A stage's settings live in its front matter; the editor reads the keys it knows and
 * writes them back in the shape the vendored stages use, leaving every other key and the prompt body as they are.
 */

/** A new block's id: kebab-case, 2 to 80 characters, starting with a letter. */
export const newBlockIdSchema = z
  .string()
  .trim()
  .min(2, "Use at least 2 characters for a block id")
  .max(80, "Keep a block id to 80 characters")
  .regex(/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/, "Use lowercase letters, digits and single dashes (kebab-case), starting with a letter");

export const stageExecutions = ["ALWAYS", "CONDITIONAL"] as const;

const kebab = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Use kebab-case ids");

/** The stage settings the editor changes. */
export const stageFieldsSchema = z.object({
  name: z.string().trim().max(120).default(""),
  phase: kebab,
  execution: z.enum(stageExecutions),
  condition: z.string().trim().max(500).default(""),
  leadAgent: kebab.nullable(),
  supportAgents: z.array(kebab).max(20).default([]),
  reviewer: kebab.nullable().default(null),
  reviewArtifact: kebab.nullable().default(null),
  reviewerMaxIterations: z.number().int().min(1).max(10).nullable().default(null),
  produces: z.array(kebab).max(50).default([]),
  consumes: z.array(z.object({ artifact: kebab, required: z.boolean() })).max(50).default([]),
  requiresStage: z.array(kebab).max(50).default([]),
  scopes: z.array(kebab).max(50).default([]),
  sensors: z.array(kebab).max(30).default([]),
  /** The stage's summary goes to the person to confirm when the scope turns summary confirmation on. */
  summaryConfirmation: z.boolean().default(false),
  /** Human validation (the sample's approval gate): on by default; off, the stage needs no person's approval. */
  humanValidation: z.boolean().default(true),
});

export type StageFields = z.infer<typeof stageFieldsSchema>;

type Entry = { key: string | null; lines: string[] };

/** The front matter as top-level entries (a key and its indented lines), and the body after it. */
function split(body: string): { entries: Entry[]; rest: string } | null {
  const text = body.replace(/\r\n/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!match) return null;
  const entries: Entry[] = [];
  for (const line of (match[1] ?? "").split("\n")) {
    const key = /^([A-Za-z_][A-Za-z0-9_]*):(?:\s|$)/.exec(line)?.[1];
    if (key) entries.push({ key, lines: [line] });
    else if (entries.length > 0) entries[entries.length - 1]?.lines.push(line);
    else entries.push({ key: null, lines: [line] });
  }
  return { entries, rest: text.slice(match[0].length) };
}

function scalar(entry: Entry | undefined): string {
  const value = (entry?.lines[0] ?? "").replace(/^[^:]+:\s*/, "").trim();
  return value.replace(/^["']|["']$/g, "");
}

function list(entry: Entry | undefined): string[] {
  if (!entry) return [];
  const inline = /^\[(.*)\]$/.exec(scalar(entry));
  if (inline) {
    return (inline[1] ?? "")
      .split(",")
      .map((item) => item.trim().replace(/^["']|["']$/g, ""))
      .filter(Boolean);
  }
  return entry.lines
    .slice(1)
    .map((line) => /^\s+-\s+(.+?)\s*$/.exec(line)?.[1])
    .filter((item): item is string => item !== undefined && !item.includes(":"));
}

function consumes(entry: Entry | undefined): StageFields["consumes"] {
  if (!entry) return [];
  const items: StageFields["consumes"] = [];
  for (const line of entry.lines.slice(1)) {
    const artifact = /^\s+-\s+artifact:\s*(\S+)/.exec(line)?.[1];
    if (artifact) {
      items.push({ artifact, required: false });
      continue;
    }
    const required = /^\s+required:\s*(\S+)/.exec(line)?.[1];
    const last = items[items.length - 1];
    if (required && last) last.required = required === "true";
    const plain = /^\s+-\s+([a-z0-9-]+)\s*$/.exec(line)?.[1];
    if (plain) items.push({ artifact: plain, required: true });
  }
  return items;
}

/** A stage block's settings, as the editor shows them. Missing keys read as their defaults. */
export function readStageFields(body: string): StageFields {
  const parsed = split(body);
  const entries = new Map((parsed?.entries ?? []).filter((entry) => entry.key).map((entry) => [entry.key as string, entry]));
  const text = (key: string) => scalar(entries.get(key));
  const iterations = Number.parseInt(text("reviewer_max_iterations"), 10);
  return {
    name: text("name"),
    phase: text("phase") || "construction",
    execution: text("execution") === "CONDITIONAL" ? "CONDITIONAL" : "ALWAYS",
    condition: text("condition"),
    leadAgent: text("lead_agent") || null,
    supportAgents: list(entries.get("support_agents")),
    reviewer: text("reviewer") || null,
    reviewArtifact: text("review_artifact") || null,
    reviewerMaxIterations: Number.isInteger(iterations) && iterations > 0 ? iterations : null,
    produces: list(entries.get("produces")),
    consumes: consumes(entries.get("consumes")),
    requiresStage: list(entries.get("requires_stage")),
    scopes: list(entries.get("scopes")),
    sensors: list(entries.get("sensors")),
    summaryConfirmation: text("summary_confirmation") === "required",
    humanValidation: text("human_validation") !== "off",
  };
}

/** Whether a stage asks a person to approve it (when its scope has stage approval on). Absent is yes. */
export function stageHumanValidation(body: string): boolean {
  return readStageFields(body).humanValidation;
}

function listLines(key: string, items: readonly string[]): string[] {
  return items.length === 0 ? [`${key}: []`] : [`${key}:`, ...items.map((item) => `  - ${item}`)];
}

function quoted(value: string): string {
  return /^[A-Za-z0-9][^:#\n]*$/.test(value) && !/^(true|false|null|yes|no|on|off)$/i.test(value) ? value : JSON.stringify(value);
}

/**
 * Writes the editor's settings into a stage body: each key the editor manages is replaced where it stands (or
 * added at the end of the front matter), keys it leaves unset are removed, and everything else is kept.
 */
export function writeStageFields(body: string, slug: string, input: StageFields, prompt?: string): string {
  const fields = stageFieldsSchema.parse(input);
  // `rest` is everything after the closing `---` line (which split consumed with its newline).
  const parsed = split(body) ?? { entries: [], rest: `\n${body.trim()}\n` };
  const managed: Record<string, string[] | null> = {
    slug: [`slug: ${slug}`],
    name: fields.name ? [`name: ${quoted(fields.name)}`] : null,
    phase: [`phase: ${fields.phase}`],
    execution: [`execution: ${fields.execution}`],
    condition: fields.condition ? [`condition: ${quoted(fields.condition)}`] : null,
    lead_agent: fields.leadAgent ? [`lead_agent: ${fields.leadAgent}`] : null,
    support_agents: listLines("support_agents", fields.supportAgents),
    reviewer: fields.reviewer ? [`reviewer: ${fields.reviewer}`] : null,
    review_artifact: fields.reviewer && fields.reviewArtifact ? [`review_artifact: ${fields.reviewArtifact}`] : null,
    reviewer_max_iterations: fields.reviewer && fields.reviewerMaxIterations ? [`reviewer_max_iterations: ${fields.reviewerMaxIterations}`] : null,
    produces: listLines("produces", fields.produces),
    consumes:
      fields.consumes.length === 0
        ? ["consumes: []"]
        : ["consumes:", ...fields.consumes.flatMap((item) => [`  - artifact: ${item.artifact}`, `    required: ${item.required}`])],
    requires_stage: listLines("requires_stage", fields.requiresStage),
    scopes: listLines("scopes", fields.scopes),
    sensors: listLines("sensors", fields.sensors),
    summary_confirmation: fields.summaryConfirmation ? ["summary_confirmation: required"] : null,
    human_validation: fields.humanValidation ? null : ["human_validation: off"],
  };
  const written = new Set<string>();
  const lines: string[] = [];
  for (const entry of parsed.entries) {
    if (entry.key && entry.key in managed) {
      written.add(entry.key);
      lines.push(...(managed[entry.key] ?? []));
    } else {
      lines.push(...entry.lines);
    }
  }
  for (const [key, value] of Object.entries(managed)) if (!written.has(key) && value) lines.push(...value);
  const rest = prompt === undefined ? parsed.rest : `\n${prompt.replace(/\r\n/g, "\n").trim()}\n`;
  return `---\n${lines.join("\n")}\n---\n${rest}`;
}

/** The prompt part of a stage body: everything after the front matter. */
export function stagePrompt(body: string): string {
  return (split(body)?.rest ?? body).replace(/^\n+/, "");
}

/** A new block's starting body, valid for its type, for the person to fill in. */
export function blockTemplate(type: BlockType, id: string, options: { scopes?: readonly string[] } = {}): string {
  const title = id.replace(/-/g, " ").replace(/^./, (char) => char.toUpperCase());
  switch (type) {
    case "stage":
      return writeStageFields(
        "---\n---\n",
        id,
        stageFieldsSchema.parse({ phase: "construction", execution: "ALWAYS", leadAgent: null, scopes: [...(options.scopes ?? [])] }),
        `# ${title}\n\n## Steps\n\n1. Describe what this stage does, step by step.\n2. Name what it writes, and where.\n`,
      );
    case "scope":
      return [
        "---",
        `name: ${id}`,
        "depth: Standard",
        `description: ${title}`,
        "learnings: off",
        "summary_confirmation: off",
        "plan_approval: on",
        "stage_approval: on",
        "collaborators: off",
        "---",
        "",
        `# ${id} scope`,
        "",
        "Describe the work this scope is for and how deep it goes.",
        "",
      ].join("\n");
    case "agent":
      return ["---", `name: ${id}`, `display_name: ${title}`, `description: ${title}.`, "---", "", `# ${title}`, "", "Describe who this agent is and how it works.", ""].join("\n");
    case "sensor":
      // The manifest shape the engine reads (id, default_severity); a gate sensor checks the stage's documents.
      return [
        "---",
        `id: ${id}`,
        "kind: deterministic",
        "default_severity: advisory",
        "fire_on: gate",
        `description: ${title}.`,
        "---",
        "",
        `# ${title}`,
        "",
        "Describe what this sensor checks and when it fails.",
        "",
      ].join("\n");
    case "artifact":
      // The shape the baseline derives for artifacts: who produces it, whether anything consumes it.
      return ["produced-by: ", "terminal: true", "optional: false", `description: ${title}.`, ""].join("\n");
    case "rule":
      return [`# ${title}`, "", "- Write the rule as a short, checkable statement.", ""].join("\n");
    default:
      return ["---", `name: ${id}`, `description: ${title}.`, "---", "", `# ${title}`, ""].join("\n");
  }
}
