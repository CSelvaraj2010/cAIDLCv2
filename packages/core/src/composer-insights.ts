/**
 * Composer insights (ADR 0004, slice 29): what a platform admin should look at before saving a workflow
 * version. They warn; they never block a save.
 */

/** What a stage's front matter says it produces, consumes, and needs to have run before it. */
export type StageDependencies = {
  produces: string[];
  optionalProduces: string[];
  consumes: { artifact: string; required: boolean }[];
  requiresStage: string[];
};

/** Reads `produces`, `optional_produces`, `consumes` (artifact and required), and `requires_stage`. */
export function stageDependencies(body: string): StageDependencies {
  const result: StageDependencies = { produces: [], optionalProduces: [], consumes: [], requiresStage: [] };
  const lines = body.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return result;
  let key: string | null = null;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "---") break;
    const top = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (top?.[1]) {
      key = top[1];
      const inline = /^\[(.*)\]$/.exec((top[2] ?? "").trim());
      if (inline) {
        const items = (inline[1] ?? "").split(",").map((part) => part.trim()).filter(Boolean);
        if (key === "produces") result.produces.push(...items);
        if (key === "optional_produces") result.optionalProduces.push(...items);
        if (key === "requires_stage") result.requiresStage.push(...items);
        if (key === "consumes") result.consumes.push(...items.map((artifact) => ({ artifact, required: true })));
      }
      continue;
    }
    const entry = /^\s+-\s+(?:artifact:\s*)?([A-Za-z0-9._-]+)\s*$/.exec(line);
    if (entry?.[1]) {
      const value = entry[1];
      if (key === "produces") result.produces.push(value);
      else if (key === "optional_produces") result.optionalProduces.push(value);
      else if (key === "requires_stage") result.requiresStage.push(value);
      else if (key === "consumes") result.consumes.push({ artifact: value, required: true });
      continue;
    }
    const required = /^\s+required:\s*(true|false)\s*$/.exec(line);
    if (required && key === "consumes") {
      const last = result.consumes.at(-1);
      if (last) last.required = required[1] === "true";
    }
  }
  return result;
}

export type InsightKind = "no-scope" | "orphaned-artifact" | "missing-producer" | "out-of-order" | "cycle";

export type Insight = {
  kind: InsightKind;
  message: string;
  /** The stages the insight is about, for highlighting their cards. */
  stageIds: string[];
  artifactId?: string;
};

export type InsightInput = {
  /** Phase order. */
  phases: readonly string[];
  placements: readonly { stageId: string; phaseId: string; position: number; scopes: Readonly<Record<string, string | undefined>> }[];
  scopeIds: readonly string[];
  /** Dependencies of each stage block, by stage id. A stage with none listed is treated as having none. */
  stages: Readonly<Record<string, StageDependencies | undefined>>;
  /** Artifact block ids in the library. */
  artifacts: readonly string[];
};

/**
 * The warnings for one composition: a placement no scope executes, an artifact no placed stage produces or
 * consumes, a required input no placed stage produces, a stage placed before one it depends on, and a
 * dependency cycle among placed stages.
 */
export function workflowInsights(input: InsightInput): Insight[] {
  const insights: Insight[] = [];
  const phaseIndex = new Map(input.phases.map((phase, index) => [phase, index]));
  const ordered = [...input.placements].sort(
    (left, right) => (phaseIndex.get(left.phaseId) ?? 0) - (phaseIndex.get(right.phaseId) ?? 0) || left.position - right.position,
  );
  const order = new Map(ordered.map((placement, index) => [placement.stageId, index]));
  const placed = new Set(ordered.map((placement) => placement.stageId));
  const deps = (stageId: string): StageDependencies =>
    input.stages[stageId] ?? { produces: [], optionalProduces: [], consumes: [], requiresStage: [] };

  for (const placement of ordered) {
    if (!input.scopeIds.some((scopeId) => placement.scopes[scopeId] === "EXECUTE")) {
      insights.push({ kind: "no-scope", message: `${placement.stageId} is in no scope, so it never runs`, stageIds: [placement.stageId] });
    }
  }

  const producers = new Map<string, string[]>();
  const consumers = new Map<string, string[]>();
  for (const stageId of placed) {
    const stage = deps(stageId);
    for (const artifact of [...stage.produces, ...stage.optionalProduces]) producers.set(artifact, [...(producers.get(artifact) ?? []), stageId]);
    for (const { artifact } of stage.consumes) consumers.set(artifact, [...(consumers.get(artifact) ?? []), stageId]);
  }
  for (const artifact of [...input.artifacts].sort()) {
    if (!producers.has(artifact) && !consumers.has(artifact)) {
      insights.push({ kind: "orphaned-artifact", message: `No placed stage produces or consumes ${artifact}`, stageIds: [], artifactId: artifact });
    }
  }
  for (const stageId of ordered.map((placement) => placement.stageId)) {
    for (const { artifact, required } of deps(stageId).consumes) {
      if (required && !producers.has(artifact)) {
        insights.push({ kind: "missing-producer", message: `${stageId} needs ${artifact}, which no placed stage produces`, stageIds: [stageId], artifactId: artifact });
      }
    }
  }

  // Edges run from a stage to each placed stage it depends on: a required stage, or a producer of an input.
  const edges = new Map<string, Set<string>>();
  for (const stageId of placed) {
    const stage = deps(stageId);
    const needs = new Set<string>();
    for (const required of stage.requiresStage) if (placed.has(required) && required !== stageId) needs.add(required);
    for (const { artifact } of stage.consumes) {
      for (const producer of producers.get(artifact) ?? []) if (producer !== stageId) needs.add(producer);
    }
    edges.set(stageId, needs);
  }
  // A stage placed before a stage it requires, or before every producer of a required input.
  const at = (stageId: string) => order.get(stageId) ?? 0;
  for (const stageId of ordered.map((placement) => placement.stageId)) {
    const stage = deps(stageId);
    const late = new Set<string>();
    for (const required of stage.requiresStage) if (placed.has(required) && at(required) > at(stageId)) late.add(required);
    for (const { artifact, required } of stage.consumes) {
      const others = (producers.get(artifact) ?? []).filter((producer) => producer !== stageId);
      if (required && others.length > 0 && others.every((producer) => at(producer) > at(stageId))) {
        late.add([...others].sort((left, right) => at(left) - at(right))[0] as string);
      }
    }
    for (const need of [...late].sort()) {
      insights.push({ kind: "out-of-order", message: `${stageId} runs before ${need}, which it depends on`, stageIds: [stageId, need] });
    }
  }

  const state = new Map<string, "visiting" | "done">();
  const seen = new Set<string>();
  const visit = (stageId: string, path: string[]) => {
    if (state.get(stageId) === "done") return;
    if (state.get(stageId) === "visiting") {
      const cycle = path.slice(path.indexOf(stageId));
      const key = [...cycle].sort().join(",");
      if (!seen.has(key)) {
        seen.add(key);
        insights.push({ kind: "cycle", message: `Dependency cycle: ${[...cycle, stageId].join(" → ")}`, stageIds: cycle });
      }
      return;
    }
    state.set(stageId, "visiting");
    for (const need of [...(edges.get(stageId) ?? [])].sort()) visit(need, [...path, stageId]);
    state.set(stageId, "done");
  };
  for (const stageId of [...placed].sort()) visit(stageId, []);
  return insights;
}

/** What a stage block says about its gates (slice 50): read on the server from each stage's front matter. */
export type StageGating = {
  humanValidation: boolean;
  summaryConfirmation: boolean;
  reviewer: string | null;
  sensors: number;
};

/** A scope's process pauses, from its front matter. */
export type ScopeGating = { planApproval: boolean; stageApproval: boolean; summaryConfirmation: boolean };

export type AutonomyLevel = "person" | "agent" | "autonomous";

export type AutonomyRow = {
  stageId: string;
  phaseId: string;
  /** The gates a person answers on this stage. */
  gates: ("stage approval" | "summary confirmation")[];
  reviewer: string | null;
  sensors: number;
  level: AutonomyLevel;
};

/**
 * The per-stage autonomy profile of one scope (slice 50, as the sample's Composer insights: a per-stage
 * human-gating roll-up). A stage is person-gated when a person approves it or confirms its summary, agent-reviewed
 * when only a reviewer agent judges it, else autonomous (sensors may still check it). The first stage of the
 * initialization phase runs before the plan, so the plan approval gate is reported for the scope, not a stage.
 */
export function autonomyProfile(input: {
  phases: readonly string[];
  placements: InsightInput["placements"];
  scopeId: string;
  scope: ScopeGating;
  stages: Readonly<Record<string, StageGating>>;
}): { planApproval: boolean; rows: AutonomyRow[]; counts: Record<AutonomyLevel, number> } {
  const order = new Map(input.phases.map((phase, index) => [phase, index]));
  const rows = input.placements
    .filter((placement) => placement.scopes[input.scopeId] === "EXECUTE")
    .sort((left, right) => (order.get(left.phaseId) ?? 0) - (order.get(right.phaseId) ?? 0) || left.position - right.position)
    .map((placement): AutonomyRow => {
      const stage = input.stages[placement.stageId] ?? { humanValidation: true, summaryConfirmation: false, reviewer: null, sensors: 0 };
      const gates: AutonomyRow["gates"] = [];
      if (input.scope.stageApproval && stage.humanValidation) gates.push("stage approval");
      if (input.scope.summaryConfirmation && stage.summaryConfirmation) gates.push("summary confirmation");
      const level: AutonomyLevel = gates.length > 0 ? "person" : stage.reviewer ? "agent" : "autonomous";
      return { stageId: placement.stageId, phaseId: placement.phaseId, gates, reviewer: stage.reviewer, sensors: stage.sensors, level };
    });
  const counts: Record<AutonomyLevel, number> = { person: 0, agent: 0, autonomous: 0 };
  for (const row of rows) counts[row.level] += 1;
  return { planApproval: input.scope.planApproval, rows, counts };
}
