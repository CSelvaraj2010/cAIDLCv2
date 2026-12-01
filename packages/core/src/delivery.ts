import { z } from "zod";
import { unitDependencies } from "./lane.js";
import { trackersFromOutput } from "./wait.js";
import { branchRecordSchema } from "./repository.js";
import { prStrategySchema, type PrStrategy } from "./space.js";

const unitIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const workUnitSchema = z.object({
  id: unitIdSchema,
  title: z.string().min(1),
});

export type WorkUnit = z.infer<typeof workUnitSchema>;

export const pullRequestPlanSchema = z.object({
  id: z.string().min(1),
  unitIds: z.array(unitIdSchema),
  head: z.string().min(1),
  /** Set when a host opened it (slice 24): its page and number. Local refs have neither. */
  url: z.string().url().optional(),
  number: z.number().int().positive().optional(),
  host: z.enum(["local", "github", "azure-devops"]).optional(),
  /** The repository it was opened on, for a space with several (slice 42). Absent: the first. */
  repository: z.string().min(1).optional(),
});

export type PullRequestPlan = z.infer<typeof pullRequestPlanSchema>;

export const tracedFileSchema = z.object({
  unitId: unitIdSchema,
  path: z.string().min(1),
});

export type TracedFile = z.infer<typeof tracedFileSchema>;

export const environmentRecordSchema = z.object({
  stageId: unitIdSchema,
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/),
});

export type EnvironmentRecord = z.infer<typeof environmentRecordSchema>;

export const deliveryRecordSchema = z.object({
  units: z.array(workUnitSchema),
  pullRequests: z.array(pullRequestPlanSchema),
  files: z.array(tracedFileSchema),
  environments: z.array(environmentRecordSchema),
  /** The engine's intent branch when the space has a bound repository. */
  branch: branchRecordSchema.nullable().optional(),
  /** The intent branch in each further repository of the space (slice 42). */
  branches: z.array(branchRecordSchema).optional(),
});

export type DeliveryRecord = z.infer<typeof deliveryRecordSchema>;

/** One pull request for the run, or one pull request for each unit. */
export function pullRequestsFor(strategy: PrStrategy, units: readonly WorkUnit[]): { id: string; unitIds: string[] }[] {
  const parsedStrategy = prStrategySchema.parse(strategy);
  const parsed = units.map((unit) => workUnitSchema.parse(unit));
  if (parsed.length === 0) return [];
  if (parsedStrategy === "intent-pr") {
    return [{ id: "intent", unitIds: parsed.map((unit) => unit.id) }];
  }
  return parsed.map((unit) => ({ id: unit.id, unitIds: [unit.id] }));
}

/** A changed path belongs to the unit that declared it. */
export function traceFiles(
  units: readonly { id: string; paths: readonly string[] }[],
  changed: readonly string[],
): TracedFile[] {
  const present = new Set(changed);
  const traces: TracedFile[] = [];
  for (const unit of units) {
    const id = unitIdSchema.parse(unit.id);
    for (const file of unit.paths) {
      if (!present.has(file)) continue;
      traces.push({ unitId: id, path: file });
    }
  }
  return traces;
}

/** `environment: name` lines in a deployment stage's output. */
export function environmentsFromOutput(stageId: string, body: string): EnvironmentRecord[] {
  const parsedStage = unitIdSchema.parse(stageId);
  const names: string[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^environment:\s+([A-Za-z0-9][A-Za-z0-9._-]{0,63})\s*$/.exec(line.trim());
    const name = match?.[1];
    if (name && !names.includes(name)) names.push(name);
  }
  return names.map((name) => environmentRecordSchema.parse({ stageId: parsedStage, name }));
}

const fileHeader = /^file:\s+([a-z0-9]+(?:-[a-z0-9]+)*)\s+([A-Za-z0-9._/-]+)\s*$/;

export type UnitFile = { path: string; body: string };

export type SnapshottedUnit = WorkUnit & { files: UnitFile[]; dependsOn: string[] };

/**
 * Units, file bodies, and environments copied from a stage output on the host.
 * A file block is `file: unitId path`, the body lines, and a `<<<` line.
 */
export function snapshotStageDelivery(
  stageId: string,
  body: string,
): { units: SnapshottedUnit[]; environments: EnvironmentRecord[]; trackers: string[] } {
  const units: SnapshottedUnit[] = unitsFromOutput(body).map((unit) => ({
    ...unit,
    files: [],
    dependsOn: [],
  }));
  const dependencies = unitDependencies(
    body,
    units.map((unit) => unit.id),
  );
  for (const unit of units) unit.dependsOn = dependencies.get(unit.id) ?? [];
  const lines = body.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const header = fileHeader.exec((lines[index] ?? "").trim());
    if (!header?.[1] || !header[2]) continue;
    const unitId = header[1];
    const filePath = relativeFilePath(header[2]);
    const collected: string[] = [];
    let closed = false;
    for (index += 1; index < lines.length; index += 1) {
      if ((lines[index] ?? "") === "<<<") {
        closed = true;
        break;
      }
      collected.push(lines[index] ?? "");
    }
    if (!closed) {
      throw new Error(`File ${filePath} has no end`);
    }
    const text = collected.join("\n");
    if (text.length === 0) {
      throw new Error(`File ${filePath} has no body`);
    }
    const unit = units.find((item) => item.id === unitId);
    if (!unit) {
      throw new Error(`File ${filePath} names unit ${unitId} which is not in the output`);
    }
    unit.files.push({ path: filePath, body: text.endsWith("\n") ? text : `${text}\n` });
  }
  return { units, environments: environmentsFromOutput(stageId, body), trackers: trackersFromOutput(body) };
}

function relativeFilePath(filePath: string): string {
  if (
    filePath.includes("\\") ||
    filePath.startsWith("/") ||
    filePath.split("/").includes("..") ||
    filePath.split("/").includes("")
  ) {
    throw new Error(`Refusing path ${filePath}`);
  }
  return filePath;
}

/** `unit: id title` lines in a stage output. */
export function unitsFromOutput(body: string): WorkUnit[] {
  const units: WorkUnit[] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^unit:\s+([a-z0-9]+(?:-[a-z0-9]+)*)\s+(\S(?:.*\S)?)\s*$/.exec(line.trim());
    if (!match?.[1] || !match[2]) continue;
    if (units.some((unit) => unit.id === match[1])) continue;
    units.push({ id: match[1], title: match[2] });
  }
  return units;
}

export function emptyDelivery(): DeliveryRecord {
  return { units: [], pullRequests: [], files: [], environments: [] };
}

/** Builds the execution record for units, pull requests, traced files, and environments. */
export function buildDelivery(input: {
  units: readonly WorkUnit[];
  strategy: PrStrategy;
  files: readonly TracedFile[];
  environments: readonly EnvironmentRecord[];
  pullRequests?: readonly PullRequestPlan[];
}): DeliveryRecord {
  const units = input.units.map((unit) => workUnitSchema.parse(unit));
  const pullRequests =
    input.pullRequests?.map((request) => pullRequestPlanSchema.parse(request)) ??
    pullRequestsFor(input.strategy, units).map((request) => ({
      id: request.id,
      unitIds: request.unitIds,
      head: `pr-${request.id}`,
    }));
  return deliveryRecordSchema.parse({
    units,
    pullRequests,
    files: input.files.map((file) => tracedFileSchema.parse(file)),
    environments: input.environments.map((environment) => environmentRecordSchema.parse(environment)),
  });
}

/** Environment names recorded for one stage. */
export function readEnvironment(record: DeliveryRecord, stageId: string): string[] {
  const parsed = deliveryRecordSchema.parse(record);
  return parsed.environments.filter((environment) => environment.stageId === stageId).map((environment) => environment.name);
}
