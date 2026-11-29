import { z } from "zod";

const unitIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

/**
 * Lane states (ADR 0005). READY and BLOCKED wait to start; RUNNING has a lane run; MERGED is integrated into
 * the intent branch (shown as "Integrated"); FAILED and SKIPPED stopped. COMPLETE is the pre-slice-32 record.
 */
export const laneStatusValues = ["READY", "RUNNING", "BLOCKED", "COMPLETE", "MERGED", "FAILED", "SKIPPED"] as const;

export type LaneStatus = (typeof laneStatusValues)[number];

export const constructionLaneSchema = z.object({
  executionId: z.string().min(1),
  laneId: unitIdSchema,
  unitSlug: unitIdSchema,
  status: z.enum(laneStatusValues),
  dependsOn: z.array(unitIdSchema),
  /** The lane's own run on the lane engine (slice 32). */
  runId: z.string().nullable().default(null),
  /** The lane's branch, `<intent branch>--s<k>-unit-<slug>`. */
  branch: z.string().nullable().default(null),
  /** The wave the lane started in: 1 is the walking skeleton. */
  wave: z.number().int().positive().nullable().default(null),
});

export type ConstructionLane = z.infer<typeof constructionLaneSchema>;

export type ConstructionLaneInput = Omit<ConstructionLane, "executionId" | "runId" | "branch" | "wave"> &
  Partial<Pick<ConstructionLane, "runId" | "branch" | "wave">>;

/** A stage that upstream repeats for every unit of work: `for_each: unit-of-work` in its front matter. */
export function isPerUnitStage(body: string): boolean {
  const head = body.startsWith("---") ? (body.split(/\r?\n---/)[0] ?? "") : "";
  return /^for_each:\s*unit-of-work\s*$/m.test(head);
}

/** A lane's branch (ADR 0005): the intent branch, its wave, and the unit. */
export function laneBranch(intentBranch: string, wave: number, unitSlug: string): string {
  return `${intentBranch}--s${wave}-unit-${unitIdSchema.parse(unitSlug)}`;
}

/** Done for scheduling: nothing more will run for it. */
export function laneSettled(status: LaneStatus): boolean {
  return status === "MERGED" || status === "FAILED" || status === "SKIPPED" || status === "COMPLETE";
}

/**
 * The next lanes to start (ADR 0005): BLOCKED lanes whose dependencies are all integrated become READY; up to
 * `parallelism` lanes run at once, READY ones starting in record order. The first wave is the walking skeleton
 * alone: the first ready lane, until it is integrated. Nothing starts while a lane has failed (halt).
 */
export function scheduleLanes(
  lanes: readonly Pick<ConstructionLane, "laneId" | "status" | "dependsOn">[],
  parallelism: number,
  options: { batch?: boolean; only?: readonly string[] } = {},
): { start: string[]; unblock: string[]; halted: boolean; done: boolean } {
  const integrated = new Set(lanes.filter((lane) => lane.status === "MERGED" || lane.status === "COMPLETE").map((lane) => lane.laneId));
  const unblock = lanes
    .filter((lane) => lane.status === "BLOCKED" && lane.dependsOn.every((dependency) => integrated.has(dependency)))
    .map((lane) => lane.laneId);
  const halted = lanes.some((lane) => lane.status === "FAILED");
  const running = lanes.filter((lane) => lane.status === "RUNNING").length;
  const ready = lanes.filter((lane) => lane.status === "READY" || unblock.includes(lane.laneId)).map((lane) => lane.laneId);
  // A revision (slice 37) runs only the lanes sent back, as their own batch, before anything new starts.
  const eligible = options.only && options.only.length > 0 ? ready.filter((id) => options.only?.includes(id)) : ready;
  const skeletonPending = integrated.size === 0;
  const revising = !!options.only && options.only.length > 0;
  // Gate every batch (ADR 0005): a batch starts together, and the next waits for it to settle.
  const room = revising
    ? running === 0
      ? Math.max(1, Math.min(32, parallelism))
      : 0
    : skeletonPending
    ? running === 0
      ? 1
      : 0
    : options.batch && running > 0
      ? 0
      : Math.max(0, Math.min(32, parallelism) - running);
  const start = halted ? [] : eligible.slice(0, room);
  const done = running === 0 && start.length === 0;
  return { start, unblock, halted, done };
}

/**
 * One lane per unit. A unit with no dependency is ready. A unit that depends on
 * another unit is blocked. This does not choose which stage runs.
 */
export function constructionLanes(
  units: readonly { id: string; dependsOn: readonly string[] }[],
): ConstructionLaneInput[] {
  const ids = units.map((unit) => unitIdSchema.parse(unit.id));
  if (new Set(ids).size !== ids.length) {
    throw new Error("Lane plan names a unit twice");
  }
  const known = new Set(ids);
  const edges = new Map<string, string[]>();
  for (const [index, unit] of units.entries()) {
    const id = ids[index] ?? unitIdSchema.parse(unit.id);
    const dependsOn: string[] = [];
    for (const dependency of unit.dependsOn) {
      const parsed = unitIdSchema.parse(dependency);
      if (parsed === id) {
        throw new Error(`Lane ${id} depends on itself`);
      }
      if (!known.has(parsed)) {
        throw new Error(`Lane ${id} depends on missing unit ${parsed}`);
      }
      if (!dependsOn.includes(parsed)) dependsOn.push(parsed);
    }
    edges.set(id, dependsOn);
  }
  assertAcyclic(ids, edges);
  return ids.map((id) => {
    const dependsOn = edges.get(id) ?? [];
    return {
      laneId: id,
      unitSlug: id,
      status: dependsOn.length === 0 ? "READY" : "BLOCKED",
      dependsOn,
    };
  });
}

/** Dependencies for the units already declared in a stage output. */
export function unitDependencies(body: string, unitIds: readonly string[]): Map<string, string[]> {
  const ids = unitIds.map((id) => unitIdSchema.parse(id));
  const fence = unitsFence(body);
  const lines = dependsLines(body);
  if (fence !== undefined && lines.length > 0) {
    throw new Error("Lane plan uses two forms");
  }
  if (fence === undefined && lines.length === 0) {
    return new Map(ids.map((id) => [id, []]));
  }
  const declared = fence ?? dependsMap(lines);
  for (const name of declared.keys()) {
    if (!ids.includes(name)) {
      throw new Error(`Lane plan names ${name} which is not a unit`);
    }
  }
  if (fence !== undefined) {
    for (const id of ids) {
      if (!declared.has(id)) {
        throw new Error(`Unit ${id} is missing from the lane plan`);
      }
    }
    return declared;
  }
  return new Map(ids.map((id) => [id, declared.get(id) ?? []]));
}

function dependsLines(body: string): string[][] {
  const lines: string[][] = [];
  for (const line of body.split(/\r?\n/)) {
    const match = /^depends:\s+(\S+(?:\s+\S+)*)\s*$/.exec(line.trim());
    if (!match?.[1]) continue;
    // `depends: none` (as in `environment: none`) says there are no dependencies: it is not a line to read.
    if (/^(none|-)$/i.test(match[1].trim())) continue;
    const parts = match[1].split(/\s+/);
    if (parts.length < 2 || parts.some((part) => !unitIdSchema.safeParse(part).success)) {
      throw new Error("Lane plan is not readable");
    }
    lines.push(parts);
  }
  return lines;
}

function dependsMap(lines: readonly (readonly string[])[]): Map<string, string[]> {
  const declared = new Map<string, string[]>();
  for (const parts of lines) {
    const [unit, ...dependsOn] = parts;
    if (!unit) throw new Error("Lane plan is not readable");
    if (declared.has(unit)) {
      throw new Error(`Lane plan names ${unit} twice`);
    }
    declared.set(unit, [...dependsOn]);
  }
  return declared;
}

function unitsFence(body: string): Map<string, string[]> | undefined {
  const lines = body.split(/\r?\n/);
  const fences: string[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    if (!/^```ya?ml\s*$/.test((lines[index] ?? "").trim())) continue;
    const collected: string[] = [];
    let closed = false;
    for (index += 1; index < lines.length; index += 1) {
      if (/^```\s*$/.test((lines[index] ?? "").trim())) {
        closed = true;
        break;
      }
      collected.push(lines[index] ?? "");
    }
    if (!closed) throw new Error("Lane plan is not readable");
    fences.push(collected.join("\n"));
  }
  const plans = fences.filter((fence) => /^[ \t]*units:[ \t]*$/m.test(fence));
  if (plans.length > 1) throw new Error("Lane plan names units twice");
  const plan = plans[0];
  if (plan === undefined) return undefined;
  return parseUnitsFence(plan);
}

function parseUnitsFence(text: string): Map<string, string[]> {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((line) => line.trim() === "units:");
  if (start < 0) throw new Error("Lane plan is not readable");
  const declared = new Map<string, string[]>();
  let current: string | undefined;
  let listing = false;
  for (const line of lines.slice(start + 1)) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    const name = /^-\s+name:\s*([a-z0-9]+(?:-[a-z0-9]+)*)\s*$/.exec(trimmed);
    if (name?.[1]) {
      if (declared.has(name[1])) throw new Error(`Lane plan names ${name[1]} twice`);
      current = name[1];
      declared.set(current, []);
      listing = false;
      continue;
    }
    if (!current) throw new Error("Lane plan is not readable");
    if (/^kind:\s*\S+\s*$/.test(trimmed)) continue;
    const flow = /^depends_on:\s*(.*)$/.exec(trimmed);
    if (flow) {
      const rest = (flow[1] ?? "").trim();
      if (rest === "") {
        listing = true;
        continue;
      }
      if (rest === "[]") {
        listing = false;
        continue;
      }
      const inline = /^\[([a-z0-9]+(?:-[a-z0-9]+)*(?:\s*,\s*[a-z0-9]+(?:-[a-z0-9]+)*)*)\]$/.exec(rest);
      const names = inline?.[1]?.split(/\s*,\s*/) ?? [];
      if (!inline || names.some((item) => !unitIdSchema.safeParse(item).success)) {
        throw new Error("Lane plan is not readable");
      }
      declared.set(current, names);
      listing = false;
      continue;
    }
    if (listing) {
      const item = /^-\s+([a-z0-9]+(?:-[a-z0-9]+)*)\s*$/.exec(trimmed);
      if (!item?.[1]) throw new Error("Lane plan is not readable");
      declared.get(current)?.push(item[1]);
      continue;
    }
    throw new Error("Lane plan is not readable");
  }
  if (current === undefined) throw new Error("Lane plan is not readable");
  return declared;
}

function assertAcyclic(ids: readonly string[], edges: ReadonlyMap<string, readonly string[]>): void {
  const state = new Map<string, "open" | "done">();
  const visit = (id: string, stack: string[]): void => {
    const mark = state.get(id);
    if (mark === "done") return;
    if (mark === "open") {
      const cycle = [...stack.slice(stack.indexOf(id)), id];
      throw new Error(`Lane cycle includes ${cycle.join(", ")}`);
    }
    state.set(id, "open");
    for (const dependency of edges.get(id) ?? []) visit(dependency, [...stack, id]);
    state.set(id, "done");
  };
  for (const id of ids) visit(id, []);
}

/**
 * Skipping failed lanes (ADR 0005, halt-and-ask): they and every lane that depends on them, directly or not,
 * are skipped, since a dependent cannot integrate without them. Settled lanes stay as they are.
 */
export function lanesToSkip(
  lanes: readonly Pick<ConstructionLane, "laneId" | "status" | "dependsOn">[],
  failed: readonly string[],
): string[] {
  const skipped = new Set(failed);
  let grew = true;
  while (grew) {
    grew = false;
    for (const lane of lanes) {
      if (skipped.has(lane.laneId) || laneSettled(lane.status) || lane.status === "RUNNING") continue;
      if (lane.dependsOn.some((dependency) => skipped.has(dependency))) {
        skipped.add(lane.laneId);
        grew = true;
      }
    }
  }
  return lanes.map((lane) => lane.laneId).filter((id) => skipped.has(id));
}

/** Where the lanes stand, for the parent's gates (ADR 0005). */
export function laneState(lanes: readonly Pick<ConstructionLane, "laneId" | "status" | "wave">[]): {
  running: number;
  failed: string[];
  pending: number;
  integrated: number;
  /** The latest wave started. */
  lastWave: number;
} {
  return {
    running: lanes.filter((lane) => lane.status === "RUNNING").length,
    failed: lanes.filter((lane) => lane.status === "FAILED").map((lane) => lane.laneId),
    pending: lanes.filter((lane) => lane.status === "READY" || lane.status === "BLOCKED").length,
    integrated: lanes.filter((lane) => lane.status === "MERGED" || lane.status === "COMPLETE").length,
    lastWave: Math.max(0, ...lanes.map((lane) => lane.wave ?? 0)),
  };
}
