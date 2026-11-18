import { z } from "zod";
import type { GraphItem } from "./graph.js";

/**
 * Phase-boundary verification (upstream knowledge/aidlc-shared/verification.md).
 * When a phase's last stage is done, the engine rebuilds what it can of the traceability chain
 * from the run's own records and the knowledge graph, records PHASE_VERIFIED, and stops the
 * transition for a person when anything blocking remains.
 */

export const phaseCheckFindingSchema = z.object({
  /** blocking stops the transition until a person decides; warning is reported and carries on. */
  severity: z.enum(["blocking", "warning"]),
  /** GAP, ORPHAN and INVALID follow upstream's traceability statuses. */
  kind: z.enum(["MISSING", "GAP", "ORPHAN", "INVALID", "SENSOR", "REVIEW", "ACCEPTED"]),
  stageId: z.string().min(1).nullable(),
  message: z.string().min(1),
});

export type PhaseCheckFinding = z.infer<typeof phaseCheckFindingSchema>;

export const phaseCoverageSchema = z.object({
  label: z.string().min(1),
  covered: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
});

export type PhaseCoverage = z.infer<typeof phaseCoverageSchema>;

export const phaseCheckSchema = z.object({
  phase: z.string().min(1),
  nextPhase: z.string().min(1).nullable(),
  verdict: z.enum(["PASS", "FAIL"]),
  stages: z.array(z.string()),
  coverage: z.array(phaseCoverageSchema),
  findings: z.array(phaseCheckFindingSchema),
});

export type PhaseCheck = z.infer<typeof phaseCheckSchema>;

export type PhaseCheckStage = {
  stageId: string;
  /** Skipped stages owe the phase nothing. */
  skipped: boolean;
  /** This run stored the stage's document. */
  hasArtifact: boolean;
  /** Latest attempt's sensor verdicts. */
  sensors: readonly { sensorId: string; verdict: string; severity: string }[];
  /** Latest review verdict, when the stage had a reviewer. */
  review: "READY" | "NOT-READY" | null;
  acceptedAsIs: boolean;
};

export type PhaseCheckInput = {
  phase: string;
  nextPhase: string | null;
  stages: readonly PhaseCheckStage[];
  /** Current graph items for the intent: requirements, stories, story map entries. */
  items: readonly Pick<GraphItem, "type" | "slug" | "title" | "props">[];
};

/**
 * Which traceability rules apply at a boundary, by the phase being closed.
 * Inception → Construction: every requirement has a story, every story covers a requirement it
 * names, and, once units exist, every story is built by a unit.
 * Construction → Operation: every story planned for construction is built by a unit.
 * Other boundaries check that the phase's documents exist and its checks are settled.
 */
export function checkPhase(input: PhaseCheckInput): PhaseCheck {
  const findings: PhaseCheckFinding[] = [];
  const coverage: PhaseCoverage[] = [];
  const ran = input.stages.filter((stage) => !stage.skipped);

  for (const stage of ran) {
    if (!stage.hasArtifact) {
      findings.push({
        severity: "blocking",
        kind: "MISSING",
        stageId: stage.stageId,
        message: `${stage.stageId} finished without a stored document.`,
      });
    }
    for (const sensor of stage.sensors) {
      if (sensor.verdict === "failed") {
        findings.push({
          severity: sensor.severity === "blocking" ? "blocking" : "warning",
          kind: "SENSOR",
          stageId: stage.stageId,
          message: `Sensor ${sensor.sensorId} failed on ${stage.stageId}.`,
        });
      }
    }
    if (stage.review === "NOT-READY") {
      findings.push({
        severity: "warning",
        kind: "REVIEW",
        stageId: stage.stageId,
        message: `The last review of ${stage.stageId} read NOT-READY.`,
      });
    }
    if (stage.acceptedAsIs) {
      findings.push({
        severity: "warning",
        kind: "ACCEPTED",
        stageId: stage.stageId,
        message: `${stage.stageId} was accepted as-is after changes were asked for.`,
      });
    }
  }

  const requirements = input.items.filter((item) => item.type === "requirements");
  const stories = input.items.filter((item) => item.type === "stories");
  const mappings = input.items.filter((item) => item.type === "unit-of-work-story-map");
  const requirementSlugs = new Set(requirements.map((item) => item.slug));
  const storySlugs = new Set(stories.map((item) => item.slug));

  if (input.phase === "inception" && stories.length > 0) {
    const covered = new Set<string>();
    for (const story of stories) {
      const named = listProp(story.props, "covers");
      if (named.length === 0) {
        findings.push({
          severity: "blocking",
          kind: "ORPHAN",
          stageId: null,
          message: `Story ${label(story)} covers no requirement.`,
        });
      }
      for (const raw of named) {
        const slug = slugify(raw);
        if (requirementSlugs.has(slug)) covered.add(slug);
        else
          findings.push({
            severity: "blocking",
            kind: "INVALID",
            stageId: null,
            message: `Story ${label(story)} covers ${raw}, which is not a requirement.`,
          });
      }
    }
    for (const requirement of requirements) {
      if (!covered.has(requirement.slug)) {
        findings.push({
          severity: "blocking",
          kind: "GAP",
          stageId: null,
          message: `Requirement ${label(requirement)} has no story.`,
        });
      }
    }
    coverage.push({ label: "Requirements with stories", covered: covered.size, total: requirements.length });
  }

  if ((input.phase === "inception" || input.phase === "construction") && mappings.length > 0 && stories.length > 0) {
    const built = new Set<string>();
    for (const mapping of mappings) {
      for (const raw of listProp(mapping.props, "stories")) {
        const slug = slugify(raw);
        if (storySlugs.has(slug)) built.add(slug);
        else
          findings.push({
            severity: "blocking",
            kind: "INVALID",
            stageId: null,
            message: `Unit ${textProp(mapping.props, "unit") || mapping.slug} names story ${raw}, which does not exist.`,
          });
      }
    }
    for (const story of stories) {
      if (!built.has(story.slug)) {
        findings.push({
          severity: "blocking",
          kind: "GAP",
          stageId: null,
          message: `Story ${label(story)} is not assigned to a unit.`,
        });
      }
    }
    coverage.push({ label: "Stories with units", covered: built.size, total: stories.length });
  }

  coverage.unshift({
    label: "Stages with documents",
    covered: ran.filter((stage) => stage.hasArtifact).length,
    total: ran.length,
  });

  return phaseCheckSchema.parse({
    phase: input.phase,
    nextPhase: input.nextPhase,
    verdict: findings.some((finding) => finding.severity === "blocking") ? "FAIL" : "PASS",
    stages: input.stages.map((stage) => stage.stageId),
    coverage,
    findings,
  });
}

/** Upstream's phase-check-<phase>.md: verdict on top, coverage, findings, and the approval line. */
export function phaseCheckReport(check: PhaseCheck): string {
  const lines = [
    `# Phase check: ${check.phase}${check.nextPhase ? ` → ${check.nextPhase}` : ""}`,
    "",
    `**Verdict:** ${check.verdict}`,
    "",
    "## Coverage",
    "",
    "| Check | Covered | Total | % |",
    "|---|---|---|---|",
    ...check.coverage.map(
      (row) => `| ${row.label} | ${row.covered} | ${row.total} | ${row.total === 0 ? "n/a" : `${Math.round((row.covered / row.total) * 100)}%`} |`,
    ),
    "",
    "## Findings",
    "",
  ];
  if (check.findings.length === 0) lines.push("None.");
  for (const finding of check.findings) {
    lines.push(`- **${finding.severity === "blocking" ? "Blocking" : "Warning"}** (${finding.kind}) ${finding.message}`);
  }
  lines.push("", `- [${check.verdict === "PASS" ? "x" : " "}] Approved to cross the boundary`);
  return lines.join("\n");
}

/** Findings as change-request feedback for the stage that closes the phase. */
export function phaseCheckFeedback(check: PhaseCheck): string {
  const blocking = check.findings.filter((finding) => finding.severity === "blocking");
  return [
    `The ${check.phase} phase check failed. Resolve these before ${check.nextPhase ?? "the run"} continues:`,
    ...blocking.map((finding) => `- [${finding.kind}] ${finding.message}`),
  ].join("\n");
}

function label(item: { slug: string; title: string }): string {
  return item.title ? `${item.slug} (${item.title})` : item.slug;
}

function listProp(props: Record<string, string | string[]>, key: string): string[] {
  const value = props[key];
  return Array.isArray(value) ? value : [];
}

function textProp(props: Record<string, string | string[]>, key: string): string {
  const value = props[key];
  return typeof value === "string" ? value : "";
}

/** The graph's slug rule (packages/graph derive.ts), so story references meet item slugs. */
function slugify(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "item";
}
