import {
  phaseIds,
  ruleLayers,
  systemBaselineSchema,
  type BaselineBlock,
  type PhaseId,
  type PlanPin,
  type RuleRef,
  type ScopeMembership,
  type SystemBaseline,
} from "@caidlc/core";
import { consumedArtifacts, readFrontmatter } from "./frontmatter.js";

type StageDraft = {
  id: string;
  phase: PhaseId;
  requires: string[];
  scopeList: string[];
  produces: string[];
  optionalProduces: string[];
  body: string;
  sourcePath: string;
};

/** Turn the vendored core into the SYSTEM workflow composition and its block library. */
export function compileBaseline(plan: PlanPin): SystemBaseline {
  const stages: StageDraft[] = [];
  const scopes: { id: string; body: string; sourcePath: string }[] = [];
  const agents: BaselineBlock[] = [];
  const rules: BaselineBlock[] = [];
  const ruleRefs: RuleRef[] = [];
  const sensors: BaselineBlock[] = [];
  const knowledge: BaselineBlock[] = [];
  const skills: BaselineBlock[] = [];
  const templates: BaselineBlock[] = [];
  for (const file of plan.files) {
    if (file.path.startsWith("core/aidlc-common/stages/")) {
      stages.push(readStage(file.path, file.body, readFrontmatter(file.body)));
      continue;
    }
    if (file.path.startsWith("core/scopes/")) {
      scopes.push(readScope(file.path, file.body, readFrontmatter(file.body)));
      continue;
    }
    if (file.path.startsWith("core/agents/")) {
      agents.push(readNamedBlock("agent", file.path, file.body, "name"));
      continue;
    }
    if (file.path.startsWith("core/sensors/")) {
      sensors.push(readSensor(file.path, file.body));
      continue;
    }
    if (file.path.startsWith("core/memory/")) {
      const rule = readRule(file.path, file.body);
      rules.push(rule.block);
      ruleRefs.push(rule.ref);
      continue;
    }
    if (file.path.startsWith("core/knowledge/")) {
      knowledge.push(readKnowledge(file.path, file.body));
      continue;
    }
    if (file.path.startsWith("core/skills/")) {
      skills.push(readSkill(file.path, file.body));
      continue;
    }
    if (file.path.startsWith("core/templates/")) {
      templates.push(readTemplate(file.path, file.body));
      continue;
    }
    throw new Error(`Plan file is outside the aidlc-workflows core plan: ${file.path}`);
  }
  assertUnique(
    stages.map((stage) => stage.id),
    "stage",
  );
  assertUnique(
    scopes.map((scope) => scope.id),
    "scope",
  );
  for (const [label, blocks] of [
    ["agent", agents],
    ["rule", rules],
    ["sensor", sensors],
    ["knowledge", knowledge],
    ["skill", skills],
    ["template", templates],
  ] as const) {
    assertUnique(
      blocks.map((block) => block.id),
      label,
    );
  }
  const scopeIds = scopes.map((scope) => scope.id).sort();
  const knownScopes = new Set(scopeIds);
  const knownStages = new Set(stages.map((stage) => stage.id));
  for (const stage of stages) {
    for (const scopeId of stage.scopeList) {
      if (!knownScopes.has(scopeId)) {
        throw new Error(`Stage ${stage.id} names unknown scope ${scopeId}`);
      }
    }
    for (const required of stage.requires) {
      if (!knownStages.has(required)) {
        throw new Error(`Stage ${stage.id} requires unknown stage ${required}`);
      }
    }
    if (!(phaseIds as readonly string[]).includes(stage.phase)) {
      throw new Error(`Stage ${stage.id} names unknown phase ${stage.phase}`);
    }
  }
  const artifacts = deriveArtifacts(stages);
  assertUnique(
    artifacts.map((block) => block.id),
    "artifact",
  );
  const phases = phaseIds.filter((phase) => stages.some((stage) => stage.phase === phase)) as PhaseId[];
  const placements = phases.flatMap((phase) =>
    orderPhase(stages.filter((stage) => stage.phase === phase)).map((stage, position) => ({
      stageId: stage.id,
      phaseId: phase,
      position,
      scopes: membership(scopeIds, stage.scopeList),
    })),
  );
  return systemBaselineSchema.parse({
    repository: plan.repository,
    commit: plan.commit,
    sourceDigest: plan.digest,
    blocks: [
      ...stages.map((stage) => ({
        type: "stage" as const,
        id: stage.id,
        body: stage.body,
        sourcePath: stage.sourcePath,
      })),
      ...scopes.map((scope) => ({
        type: "scope" as const,
        id: scope.id,
        body: scope.body,
        sourcePath: scope.sourcePath,
      })),
      ...byId(agents),
      ...byId(rules),
      ...byId(sensors),
      ...artifacts,
      ...byId(knowledge),
      ...byId(skills),
      ...byId(templates),
    ],
    phases,
    placements,
    scopeIds,
    ruleRefs: [...ruleRefs].sort(compareRuleRefs),
  });
}

function readStage(
  path: string,
  body: string,
  frontmatter: ReturnType<typeof readFrontmatter>,
): StageDraft {
  const id = frontmatter.scalars.slug;
  const phase = frontmatter.scalars.phase;
  const scopeList = frontmatter.lists.scopes;
  const requires = frontmatter.lists.requires_stage;
  if (!id || !phase || !scopeList || !requires) {
    throw new Error(`Stage frontmatter is incomplete: ${path}`);
  }
  if (frontmatter.scalars.produces !== undefined || frontmatter.scalars.optional_produces !== undefined) {
    throw new Error(`Stage ${id} produces must be a list`);
  }
  if (!(phaseIds as readonly string[]).includes(phase)) {
    throw new Error(`Stage ${id} names unknown phase ${phase}`);
  }
  if (!path.endsWith(`/${id}.md`)) {
    throw new Error(`Stage file ${path} does not match slug ${id}`);
  }
  return {
    id,
    phase: phase as PhaseId,
    requires,
    scopeList,
    produces: frontmatter.lists.produces ?? [],
    optionalProduces: frontmatter.lists.optional_produces ?? [],
    body,
    sourcePath: path,
  };
}

function readScope(path: string, body: string, frontmatter: ReturnType<typeof readFrontmatter>): {
  id: string;
  body: string;
  sourcePath: string;
} {
  const id = frontmatter.scalars.name;
  if (!id) {
    throw new Error(`Scope frontmatter is incomplete: ${path}`);
  }
  if (!path.endsWith(`/aidlc-${id}.md`)) {
    throw new Error(`Scope file ${path} does not match name ${id}`);
  }
  return { id, body, sourcePath: path };
}

function membership(scopeIds: readonly string[], execute: readonly string[]): Record<string, ScopeMembership> {
  const selected = new Set(execute);
  const scopes: Record<string, ScopeMembership> = {};
  for (const scopeId of scopeIds) {
    scopes[scopeId] = selected.has(scopeId) ? "EXECUTE" : "SKIP";
  }
  return scopes;
}

function orderPhase(stages: readonly StageDraft[]): StageDraft[] {
  const byId = new Map(stages.map((stage) => [stage.id, stage]));
  const incoming = new Map(stages.map((stage) => [stage.id, 0]));
  const dependents = new Map(stages.map((stage) => [stage.id, [] as string[]]));
  for (const stage of stages) {
    for (const required of stage.requires) {
      if (!byId.has(required)) {
        continue;
      }
      incoming.set(stage.id, (incoming.get(stage.id) ?? 0) + 1);
      dependents.get(required)?.push(stage.id);
    }
  }
  const ready = [...incoming.entries()]
    .filter(([, count]) => count === 0)
    .map(([id]) => id)
    .sort();
  const ordered: StageDraft[] = [];
  while (ready.length > 0) {
    const id = ready.shift();
    const stage = id ? byId.get(id) : undefined;
    if (!id || !stage) {
      break;
    }
    ordered.push(stage);
    for (const dependent of dependents.get(id) ?? []) {
      const count = (incoming.get(dependent) ?? 0) - 1;
      incoming.set(dependent, count);
      if (count === 0) {
        ready.push(dependent);
        ready.sort();
      }
    }
  }
  if (ordered.length !== stages.length) {
    throw new Error(`Cycle among stages in phase ${stages[0]?.phase ?? "unknown"}`);
  }
  return ordered;
}

function assertUnique(ids: readonly string[], label: string): void {
  const seen = new Set<string>();
  for (const id of ids) {
    if (seen.has(id)) {
      throw new Error(`Duplicate ${label} id ${id}`);
    }
    seen.add(id);
  }
}

function readNamedBlock(type: "agent", path: string, body: string, field: "name"): BaselineBlock {
  const id = readFrontmatter(body).scalars[field] || stem(path);
  if (!id) {
    throw new Error(`${type} id is missing: ${path}`);
  }
  return { type, id, body, sourcePath: path };
}

function readSensor(path: string, body: string): BaselineBlock {
  const id = readFrontmatter(body).scalars.id || stem(path).replace(/^aidlc-/, "");
  if (!id) {
    throw new Error(`Sensor id is missing: ${path}`);
  }
  return { type: "sensor", id, body, sourcePath: path };
}

function readRule(path: string, body: string): { block: BaselineBlock; ref: RuleRef } {
  const layer = /^core\/memory\/(org|team|project)\.md$/.exec(path)?.[1];
  if (layer === "org" || layer === "team" || layer === "project") {
    const id = `aidlc-${layer}`;
    return { block: { type: "rule", id, body, sourcePath: path }, ref: { layer, ruleId: id } };
  }
  const phase = /^core\/memory\/phases\/([a-z0-9]+(?:-[a-z0-9]+)*)\.md$/.exec(path)?.[1];
  if (!phase) {
    throw new Error(`Plan file is outside the aidlc-workflows core plan: ${path}`);
  }
  const id = `aidlc-phase-${phase}`;
  return { block: { type: "rule", id, body, sourcePath: path }, ref: { layer: "phase", ruleId: id } };
}

function readKnowledge(path: string, body: string): BaselineBlock {
  const rel = path.slice("core/knowledge/".length);
  const slash = rel.indexOf("/");
  const agentDir = slash > 0 ? rel.slice(0, slash) : "";
  const file = slash > 0 ? rel.slice(slash + 1) : "";
  if (!agentDir || !file.endsWith(".md") || file.includes("/")) {
    throw new Error(`Plan file is outside the aidlc-workflows core plan: ${path}`);
  }
  const doc = file.slice(0, -3);
  const id = agentDir === "aidlc-shared" ? `shared-${doc}` : `${agentDir.replace(/^aidlc-/, "")}-${doc}`;
  return { type: "knowledge", id, body, sourcePath: path };
}

function readSkill(path: string, body: string): BaselineBlock {
  const rel = path.slice("core/skills/".length);
  const slash = rel.indexOf("/");
  const dir = slash > 0 ? rel.slice(0, slash) : "";
  if (!dir || rel.slice(slash + 1) !== "SKILL.md") {
    throw new Error(`Plan file is outside the aidlc-workflows core plan: ${path}`);
  }
  const id = readFrontmatter(body).scalars.name || dir;
  return { type: "skill", id, body, sourcePath: path };
}

function readTemplate(path: string, body: string): BaselineBlock {
  const id = stem(path);
  if (!id) {
    throw new Error(`Template id is missing: ${path}`);
  }
  return { type: "template", id, body, sourcePath: path };
}

function deriveArtifacts(stages: readonly StageDraft[]): BaselineBlock[] {
  const consumed = new Set<string>();
  const producedBy = new Map<string, string[]>();
  const required = new Set<string>();
  for (const stage of stages) {
    for (const name of consumedArtifacts(stage.body)) {
      consumed.add(name);
    }
    for (const name of stage.produces) {
      required.add(name);
      addProducer(producedBy, name, stage.id);
    }
    for (const name of stage.optionalProduces) {
      addProducer(producedBy, name, stage.id);
    }
  }
  return [...producedBy.keys()].sort().map((id) => {
    const producers = [...new Set(producedBy.get(id) ?? [])].sort();
    return {
      type: "artifact" as const,
      id,
      body: `produced-by: ${producers.join(", ")}\nterminal: ${!consumed.has(id)}\noptional: ${!required.has(id)}\n`,
      sourcePath: `derived/artifacts/${id}`,
    };
  });
}

function addProducer(producedBy: Map<string, string[]>, name: string, stageId: string): void {
  const producers = producedBy.get(name) ?? [];
  producers.push(stageId);
  producedBy.set(name, producers);
}

function byId(blocks: readonly BaselineBlock[]): BaselineBlock[] {
  return [...blocks].sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
}

function compareRuleRefs(left: RuleRef, right: RuleRef): number {
  const layer = ruleLayers.indexOf(left.layer) - ruleLayers.indexOf(right.layer);
  if (layer !== 0) {
    return layer;
  }
  return left.ruleId < right.ruleId ? -1 : left.ruleId > right.ruleId ? 1 : 0;
}

function stem(path: string): string {
  const name = path.slice(path.lastIndexOf("/") + 1);
  return name.endsWith(".md") ? name.slice(0, -3) : name;
}
