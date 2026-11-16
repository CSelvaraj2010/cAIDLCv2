import { z } from "zod";

const unitIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);

export const constructionLaneSchema = z.object({
  executionId: z.string().min(1),
  laneId: unitIdSchema,
  unitSlug: unitIdSchema,
  status: z.enum(["READY", "RUNNING", "BLOCKED", "COMPLETE"]),
  dependsOn: z.array(unitIdSchema),
});

export type ConstructionLane = z.infer<typeof constructionLaneSchema>;

export type ConstructionLaneInput = Omit<ConstructionLane, "executionId">;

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
