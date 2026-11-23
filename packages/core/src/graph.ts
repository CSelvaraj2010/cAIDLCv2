import { z } from "zod";
import type { Artifact } from "./artifact.js";

/** Registry type names. Citation tokens use these, not the fence key. */
export const graphItemTypes = [
  "requirements",
  "stories",
  "personas",
  "components",
  "decisions",
  "unit-of-work-story-map",
  "unit-of-work-dependency",
] as const;

export const graphItemTypeSchema = z.enum(graphItemTypes);

export type GraphItemType = z.infer<typeof graphItemTypeSchema>;

/**
 * Labels a projection may store. Item relationships are emitted only when the
 * target item exists. PRODUCES, CONSUMES, DERIVED_FROM, RELATES_TO, and
 * DEPENDS_ON are also stored as explicit artifact links and joined on each rebuild.
 */
export const graphEdgeLabels = [
  "HAS_SECTION",
  "HAS_ITEM",
  "DERIVED_FROM",
  "CITES",
  "COVERS",
  "FOR_PERSONA",
  "DEPENDS_ON",
  "IMPLEMENTS",
  "PRODUCES",
  "CONSUMES",
  "RELATES_TO",
] as const;

export const graphEdgeLabelSchema = z.enum(graphEdgeLabels);

export type GraphEdgeLabel = z.infer<typeof graphEdgeLabelSchema>;

/** Artifact-to-artifact edges an agent may record. Derived edges stay out of this set. */
export const businessEdgeLabels = [
  "PRODUCES",
  "CONSUMES",
  "DERIVED_FROM",
  "RELATES_TO",
  "DEPENDS_ON",
] as const;

export const businessEdgeLabelSchema = z.enum(businessEdgeLabels);

export type BusinessEdgeLabel = z.infer<typeof businessEdgeLabelSchema>;

export const graphLinkSchema = z.object({
  intentId: z.string().uuid(),
  fromStage: z.string().min(1),
  toStage: z.string().min(1),
  edge: businessEdgeLabelSchema,
});

export type GraphLink = z.infer<typeof graphLinkSchema>;

export const graphEndpointSchema = z.object({
  kind: z.enum(["artifact", "section", "item"]),
  type: z.string().min(1),
  slug: z.string().min(1),
});

export type GraphEndpoint = z.infer<typeof graphEndpointSchema>;

export const graphEdgeSchema = z.object({
  source: graphEndpointSchema,
  label: graphEdgeLabelSchema,
  target: graphEndpointSchema,
});

export type GraphEdge = z.infer<typeof graphEdgeSchema>;

export const graphSectionSchema = z.object({
  artifactId: z.string().uuid(),
  ordinal: z.number().int().nonnegative(),
  slug: z.string().min(1),
  heading: z.string().min(1),
  level: z.number().int().min(2).max(6),
  startLine: z.number().int().positive(),
  endLine: z.number().int().nonnegative(),
  content: z.string(),
  contentHash: z.string().regex(/^[a-f0-9]{64}$/),
});

export type GraphSection = z.infer<typeof graphSectionSchema>;

export const graphItemSchema = z.object({
  artifactId: z.string().uuid(),
  type: graphItemTypeSchema,
  label: z.string().min(1),
  slug: z.string().min(1),
  title: z.string(),
  ordinal: z.number().int().nonnegative(),
  props: z.record(z.string(), z.union([z.string(), z.array(z.string())])),
});

export type GraphItem = z.infer<typeof graphItemSchema>;

export const graphProjectionSchema = z.object({
  sections: z.number().int().nonnegative(),
  items: z.number().int().nonnegative(),
  edges: z.number().int().nonnegative(),
});

export type GraphProjection = z.infer<typeof graphProjectionSchema>;

export const graphCurrentSchema = z.object({
  intentId: z.string().uuid(),
  sections: z.array(graphSectionSchema),
  items: z.array(graphItemSchema),
  edges: z.array(graphEdgeSchema),
});

export type GraphCurrent = z.infer<typeof graphCurrentSchema>;

/** Rebuildable index over canonical Markdown. The orchestrator does not read it to schedule. */
export interface Graph {
  migrate(): Promise<void>;
  project(artifact: Artifact): Promise<GraphProjection>;
  current(intentId: string): Promise<GraphCurrent>;
  /** Drops sections and items whose artifact was superseded outside a projection (a restart). */
  retire?(intentId: string): Promise<void>;
  /** Reject a document whose structured blocks do not parse. A missing fence is valid. */
  check(body: string): Promise<void>;
  /** Record an artifact-to-artifact edge. Both documents must already exist. */
  link(input: GraphLink): Promise<void>;
}
