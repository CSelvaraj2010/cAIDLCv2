import { z } from "zod";
import { sensorFiresOn } from "./write-sensor.js";

export const sensorVerdicts = ["passed", "failed", "could_not_run"] as const;

export const sensorVerdictSchema = z.enum(sensorVerdicts);

export type SensorVerdict = z.infer<typeof sensorVerdictSchema>;

export const sensorSeverities = ["advisory", "blocking"] as const;

export const sensorSeveritySchema = z.enum(sensorSeverities);

export type SensorSeverity = z.infer<typeof sensorSeveritySchema>;

const sensorIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

const detailSchema = z.string().min(1).max(2_000);

export const stageSensorVerdictSchema = z.object({
  sensorId: sensorIdSchema,
  verdict: sensorVerdictSchema,
  severity: sensorSeveritySchema,
  detail: detailSchema,
});

export type StageSensorVerdict = z.infer<typeof stageSensorVerdictSchema>;

export const stageSensorReportSchema = z.object({
  enabled: z.boolean(),
  verdicts: z.array(stageSensorVerdictSchema),
});

export type StageSensorReport = z.infer<typeof stageSensorReportSchema>;

export type StageSensorInput = {
  scopeBody: string;
  stageBody: string;
  sensorBodies: Readonly<Record<string, string>>;
  artifactBody: string;
  /** Upstream artifact slugs this run has actually stored. */
  presentArtifacts: readonly string[];
  /** Body of the memory template that applies to this output. Absent when none does. */
  templateBody?: string;
};

const unavailable: Readonly<Record<string, string>> = {
  "claim-sources": "Claim sources needs the intent-capture deliverables.",
  traceability: "Traceability needs traceability.json.",
};

/**
 * The sensors a stage names, when its scope turns them on.
 * required-sections requires the applied template's H2 headings.
 * With no template, no heading is required and the output's H2 headings are reported.
 * A consumed artifact is checked only when this run has stored it.
 */
export function runStageSensors(input: StageSensorInput): StageSensorReport {
  if (!scopeRunsSensors(input.scopeBody)) {
    return { enabled: false, verdicts: [] };
  }
  const sensorIds = stageSensorIds(input.stageBody);
  const verdicts = sensorIds.flatMap((sensorId) => {
    const body = input.sensorBodies[sensorId];
    if (body === undefined) {
      throw new Error(`Sensor ${sensorId} is not in the catalog`);
    }
    // Write-mode sensors run on the files the stage changed, in its sandbox (write-sensor.ts), not here.
    if (sensorFiresOn(body) === "write") return [];
    return [checkSensor(sensorId, body, input)];
  });
  return stageSensorReportSchema.parse({ enabled: true, verdicts });
}

/** Scope frontmatter `sensors: on|off`. */
export function scopeRunsSensors(scopeBody: string): boolean {
  const value = scalar(frontmatterText(scopeBody), "sensors");
  if (value === "on") return true;
  if (value === "off") return false;
  throw new Error("Scope sensors must be on or off");
}

/** Stage frontmatter `sensors:` list. An empty list runs nothing. */
export function stageSensorIds(stageBody: string): string[] {
  const text = frontmatterText(stageBody);
  const ids = list(text, "sensors");
  if (!ids) {
    throw new Error("Stage frontmatter has no sensors list");
  }
  return ids.map((id) => sensorIdSchema.parse(id));
}

/** Stage frontmatter `produces:` names. An absent list is empty. */
export function stageProduces(stageBody: string): string[] {
  return (list(frontmatterText(stageBody), "produces") ?? []).map((id) => sensorIdSchema.parse(id));
}

/** Template blocks from the pinned methodology, keyed by id. */
export function storedTemplates(
  blocks: readonly { type: string; id: string; body: string }[],
): { id: string; body: string }[] {
  return blocks
    .filter((block) => block.type === "template" && block.id.length > 0 && block.body.length > 0)
    .map((block) => ({ id: block.id, body: block.body }));
}

/** The first stored template whose id is one of this output's names. */
export function templateBodyFor(
  templates: readonly { id: string; body: string }[],
  outputNames: readonly string[],
): string | undefined {
  for (const name of outputNames) {
    const found = templates.find((template) => template.id === name);
    if (found) return found.body;
  }
  return undefined;
}

function checkSensor(sensorId: string, body: string, input: StageSensorInput): StageSensorVerdict {
  const manifest = sensorManifest(body);
  if (manifest.id !== sensorId) {
    throw new Error(`Sensor ${sensorId} manifest names ${manifest.id}`);
  }
  const outcome = outcomeFor(sensorId, input);
  return {
    sensorId,
    verdict: outcome.verdict,
    severity: manifest.severity,
    detail: outcome.detail,
  };
}

function outcomeFor(sensorId: string, input: StageSensorInput): { verdict: SensorVerdict; detail: string } {
  if (sensorId === "required-sections") {
    return requiredSections(input.artifactBody, input.templateBody);
  }
  if (sensorId === "upstream-coverage") {
    return upstreamCoverage(input.stageBody, input.artifactBody, input.presentArtifacts);
  }
  const reason = unavailable[sensorId] ?? "This loop does not run this sensor.";
  return { verdict: "could_not_run", detail: reason };
}

function requiredSections(
  artifactBody: string,
  templateBody?: string,
): { verdict: SensorVerdict; detail: string } {
  const headings = h2Headings(artifactBody);
  const listed = headings.length === 0 ? "none" : headings.join(", ");
  const expected = templateBody ? h2Headings(templateBody) : [];
  if (expected.length === 0) {
    return {
      verdict: "passed",
      detail: cap(`No template is stored, so no heading is required. H2 headings: ${listed}.`),
    };
  }
  const missing = expected.filter((heading) => !headings.includes(heading));
  if (missing.length > 0) {
    return {
      verdict: "failed",
      detail: cap(`Missing ${missing.join(", ")}.`),
    };
  }
  return {
    verdict: "passed",
    detail: cap(`Required ${expected.join(", ")}. H2 headings: ${listed}.`),
  };
}

function upstreamCoverage(
  stageBody: string,
  artifactBody: string,
  presentArtifacts: readonly string[],
): { verdict: SensorVerdict; detail: string } {
  const present = new Set(presentArtifacts);
  const owed = readConsumes(stageBody).filter(
    (item) => (item.required || item.cited) && present.has(item.artifact),
  );
  const missing = owed.filter((item) => !cites(artifactBody, item.artifact));
  if (missing.length > 0) {
    return {
      verdict: "failed",
      detail: cap(`Missing ${missing.map((item) => item.artifact).join(", ")}.`),
    };
  }
  if (owed.length === 0) {
    return { verdict: "passed", detail: "No consumed artifact is present." };
  }
  return {
    verdict: "passed",
    detail: cap(`Cited ${owed.map((item) => item.artifact).join(", ")}.`),
  };
}

function cites(body: string, slug: string): boolean {
  const token = new RegExp(`(?:^|[^A-Za-z0-9-])${escapeRegExp(slug)}(?:[^A-Za-z0-9-]|$)`);
  return token.test(body);
}

function h2Headings(body: string): string[] {
  const headings: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^##(?!#)[ \t]+(.+?)\s*$/.exec(line);
    const raw = match?.[1];
    if (!raw) continue;
    const text = raw.replace(/^[^\p{L}\p{N}]+/u, "").trim();
    headings.push(text.length > 0 ? text : raw.trim());
  }
  return headings;
}

type Consume = { artifact: string; required: boolean; cited: boolean };

function readConsumes(stageBody: string): Consume[] {
  const text = frontmatterText(stageBody);
  const items: Consume[] = [];
  let inConsumes = false;
  let current: Partial<Consume> | undefined;
  const finish = (): void => {
    if (!current?.artifact) {
      current = undefined;
      return;
    }
    items.push({
      artifact: sensorIdSchema.parse(current.artifact),
      required: current.required ?? false,
      cited: current.cited ?? false,
    });
    current = undefined;
  };
  for (const line of text.split(/\r?\n/)) {
    if (/^[A-Za-z0-9_]+:/.test(line)) {
      finish();
      inConsumes = /^consumes:\s*$/.test(line);
      if (/^consumes:\s*\[\]\s*$/.test(line)) {
        inConsumes = false;
      }
      continue;
    }
    if (!inConsumes) continue;
    const artifact = /^\s+-\s+artifact:\s+(\S+)\s*$/.exec(line);
    if (artifact?.[1]) {
      finish();
      current = { artifact: artifact[1] };
      continue;
    }
    const required = /^\s+required:\s+(true|false)\s*$/.exec(line);
    if (required?.[1] && current) {
      current.required = required[1] === "true";
      continue;
    }
    const cited = /^\s+cited:\s+(true|false)\s*$/.exec(line);
    if (cited?.[1] && current) {
      current.cited = cited[1] === "true";
    }
  }
  finish();
  return items;
}

function sensorManifest(body: string): { id: string; severity: SensorSeverity } {
  const text = frontmatterText(body);
  const id = scalar(text, "id");
  const severity = scalar(text, "default_severity");
  if (!id) {
    throw new Error("Sensor manifest has no id");
  }
  const parsedSeverity = sensorSeveritySchema.safeParse(severity);
  if (!parsedSeverity.success) {
    throw new Error(`Sensor ${id} severity is not advisory or blocking`);
  }
  return { id: sensorIdSchema.parse(id), severity: parsedSeverity.data };
}

function frontmatterText(body: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body);
  const text = match?.[1];
  if (text === undefined) {
    throw new Error("Missing frontmatter");
  }
  return text;
}

function scalar(text: string, key: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const field = new RegExp(`^${key}:\\s*(.*)$`).exec(line);
    if (!field) continue;
    const value = (field[1] ?? "").trim();
    return value.length > 0 ? value : undefined;
  }
  return undefined;
}

function list(text: string, key: string): string[] | undefined {
  const lines = text.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const empty = new RegExp(`^${key}:\\s*\\[\\]\\s*$`).exec(line);
    if (empty) return [];
    const open = new RegExp(`^${key}:\\s*$`).exec(line);
    if (!open) continue;
    const items: string[] = [];
    for (let next = index + 1; next < lines.length; next += 1) {
      const item = lines[next] ?? "";
      if (/^[A-Za-z0-9_]+:/.test(item)) break;
      const name = /^\s+-\s+(\S+)\s*$/.exec(item)?.[1];
      if (!name || name.includes(":")) break;
      items.push(name);
    }
    return items;
  }
  return undefined;
}

function cap(detail: string): string {
  return detail.length <= 2_000 ? detail : `${detail.slice(0, 1_999)}…`;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
