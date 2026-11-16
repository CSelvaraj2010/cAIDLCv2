import { createHash } from "node:crypto";
import { parse } from "yaml";
import { businessEdgeLabels, type GraphEdge, type GraphEdgeLabel, type GraphItemType } from "@caidlc/core";

export type ItemProps = Record<string, string | string[]>;

export type DerivedSection = {
  ordinal: number;
  slug: string;
  heading: string;
  level: number;
  startLine: number;
  endLine: number;
  content: string;
  contentHash: string;
};

export type DerivedItem = {
  type: GraphItemType;
  label: string;
  slug: string;
  title: string;
  ordinal: number;
  props: ItemProps;
};

export type DerivedDocument = {
  contentHash: string;
  sections: DerivedSection[];
  citations: string[];
  items: DerivedItem[];
  artifactTypes: GraphItemType[];
};

export type ProjectionHead = {
  artifactId: string;
  artifactTypes: readonly string[];
  citations: readonly string[];
};

export type ProjectionSection = {
  artifactId: string;
  ordinal: number;
  slug: string;
};

export type ProjectionItem = {
  artifactId: string;
  type: string;
  slug: string;
  props: ItemProps;
};

type Row = Record<string, unknown>;

type Spec = {
  key: string;
  type: GraphItemType;
  label: string;
  props: (row: Row) => ItemProps;
};

const registry: readonly Spec[] = [
  {
    key: "requirements",
    type: "requirements",
    label: "Requirement",
    props: (row) => ({
      category: text(row.category),
      priority: text(row.priority),
      description: text(row.description ?? row.statement),
      acceptance_criteria: stringList(row.acceptance_criteria),
    }),
  },
  {
    key: "stories",
    type: "stories",
    label: "Story",
    props: (row) => ({
      persona: text(row.persona),
      priority: text(row.priority),
      acceptance_criteria: stringList(row.acceptance_criteria),
      depends_on: stringList(row.depends_on),
      covers: stringList(row.covers),
    }),
  },
  {
    key: "personas",
    type: "personas",
    label: "Persona",
    props: (row) => ({
      role: text(row.role),
      goals: stringList(row.goals),
      pain_points: stringList(row.pain_points),
    }),
  },
  {
    key: "components",
    type: "components",
    label: "Component",
    props: (row) => ({
      description: text(row.description),
      responsibilities: stringList(row.responsibilities),
      depends_on: stringList(row.depends_on),
    }),
  },
  {
    key: "decisions",
    type: "decisions",
    label: "Decision",
    props: (row) => ({
      status: text(row.status),
      context: text(row.context),
      decision: text(row.decision),
      consequences: text(row.consequences),
    }),
  },
  {
    key: "mappings",
    type: "unit-of-work-story-map",
    label: "StoryMapEntry",
    props: (row) => ({
      unit: text(row.unit),
      stories: stringList(row.stories),
    }),
  },
  {
    key: "contracts",
    type: "unit-of-work-dependency",
    label: "Contract",
    props: (row) => ({
      provider: text(row.provider),
      consumers: stringList(row.consumers),
      kind: text(row.kind),
      description: text(row.description),
    }),
  },
];

export function deriveDocument(body: string): DerivedDocument {
  const fences = parsedFences(body);
  const items: DerivedItem[] = [];
  const artifactTypes: GraphItemType[] = [];
  for (const spec of registry) {
    const rows = rowsFor(fences, spec.key);
    if (!rows) continue;
    artifactTypes.push(spec.type);
    items.push(...normalize(spec, rows.rows));
  }
  artifactTypes.sort();
  return {
    contentHash: sha256(body),
    sections: splitSections(body),
    citations: extractCitations(body),
    items,
    artifactTypes,
  };
}

/** Edges for the current heads. Missing targets are omitted. Order of heads does not matter. */
export function projectionEdges(input: {
  heads: readonly ProjectionHead[];
  sections: readonly ProjectionSection[];
  items: readonly ProjectionItem[];
  links?: readonly { fromArtifactId: string; toArtifactId: string; edge: GraphEdgeLabel }[];
}): GraphEdge[] {
  const present = new Set(input.items.map((item) => `${item.type}:${item.slug}`));
  const heads = new Set(input.heads.map((head) => head.artifactId));
  const business = new Set<string>(businessEdgeLabels);
  const edges = new Map<string, GraphEdge>();
  const add = (edge: GraphEdge) => {
    edges.set(edgeKey(edge), edge);
  };

  for (const section of input.sections) {
    add({
      source: artifactEndpoint(section.artifactId),
      label: "HAS_SECTION",
      target: {
        kind: "section",
        type: "section",
        slug: `${section.artifactId}:${section.ordinal}:${section.slug}`,
      },
    });
  }

  for (const item of input.items) {
    const endpoint = { kind: "item" as const, type: item.type, slug: item.slug };
    add({
      source: artifactEndpoint(item.artifactId),
      label: "HAS_ITEM",
      target: endpoint,
    });
    add({
      source: endpoint,
      label: "DERIVED_FROM",
      target: artifactEndpoint(item.artifactId),
    });
    for (const relation of relations(item, present)) add(relation);
  }

  for (const head of input.heads) {
    for (const token of head.citations) {
      for (const other of input.heads) {
        if (other.artifactId === head.artifactId) continue;
        if (!other.artifactTypes.includes(token)) continue;
        add({
          source: artifactEndpoint(head.artifactId),
          label: "CITES",
          target: artifactEndpoint(other.artifactId),
        });
      }
    }
  }

  for (const link of input.links ?? []) {
    if (!business.has(link.edge)) continue;
    if (!heads.has(link.fromArtifactId) || !heads.has(link.toArtifactId)) continue;
    add({
      source: artifactEndpoint(link.fromArtifactId),
      label: link.edge,
      target: artifactEndpoint(link.toArtifactId),
    });
  }

  return [...edges.values()].sort((left, right) => edgeKey(left).localeCompare(edgeKey(right)));
}

function relations(item: ProjectionItem, present: Set<string>): GraphEdge[] {
  const source = { kind: "item" as const, type: item.type, slug: item.slug };
  const edges: GraphEdge[] = [];
  const link = (label: GraphEdge["label"], type: string, rawIds: readonly string[]) => {
    for (const rawId of rawIds) {
      const slug = targetSlug(rawId);
      if (!slug || !present.has(`${type}:${slug}`)) continue;
      edges.push({ source, label, target: { kind: "item", type, slug } });
    }
  };

  if (item.type === "stories") {
    link("COVERS", "requirements", listProp(item.props, "covers"));
    link("DEPENDS_ON", "stories", listProp(item.props, "depends_on"));
    const persona = targetSlug(textProp(item.props, "persona"));
    if (persona && present.has(`personas:${persona}`)) {
      edges.push({
        source,
        label: "FOR_PERSONA",
        target: { kind: "item", type: "personas", slug: persona },
      });
    }
  } else if (item.type === "components") {
    link("DEPENDS_ON", "components", listProp(item.props, "depends_on"));
  } else if (item.type === "unit-of-work-story-map") {
    link("IMPLEMENTS", "stories", listProp(item.props, "stories"));
  }
  return edges;
}

function parsedFences(body: string): unknown[] {
  const values: unknown[] = [];
  for (const match of body.matchAll(/```ya?ml\s*\n([\s\S]*?)\n```/gi)) {
    values.push(parseFence(match[1] ?? ""));
  }
  return values;
}

function parseFence(body: string): unknown {
  try {
    return parse(body);
  } catch (error) {
    const message = error instanceof Error ? error.message : "invalid YAML";
    const safe = message.replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]").slice(0, 500);
    throw new Error(`Invalid structured block: ${safe}`);
  }
}

function rowsFor(fences: readonly unknown[], key: string): { rows: unknown[] } | undefined {
  let found = false;
  const rows: unknown[] = [];
  for (const fence of fences) {
    if (!fence || typeof fence !== "object" || Array.isArray(fence) || !Object.hasOwn(fence, key)) {
      continue;
    }
    found = true;
    rows.push(...asList((fence as Row)[key]));
  }
  return found ? { rows } : undefined;
}

function normalize(spec: Spec, rows: readonly unknown[]): DerivedItem[] {
  return rows.map((value, index) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Invalid structured block: item is not an object");
    }
    const row = value as Row;
    const raw = row.id ?? row.slug ?? row.name ?? row.title ?? `${spec.type}-${index + 1}`;
    const rawId = String(raw);
    return {
      type: spec.type,
      label: spec.label,
      slug: slugify(rawId),
      title: text(row.title ?? row.name ?? rawId),
      ordinal: index,
      props: spec.props(row),
    };
  });
}

function splitSections(content: string): DerivedSection[] {
  const lines = content.split(/\r?\n/);
  const headings: { level: number; heading: string; line: number }[] = [];
  lines.forEach((line, index) => {
    const match = /^(#{2,6})\s+(.+?)\s*$/.exec(line);
    if (!match?.[1] || !match[2]) return;
    headings.push({ level: match[1].length, heading: match[2].trim(), line: index });
  });
  return headings.map((heading, ordinal) => {
    const next = headings[ordinal + 1];
    // Sample endLine is the next heading's 0-based index, or the line count. startLine is 1-based.
    const endLine = next ? next.line : lines.length;
    const content = lines.slice(heading.line + 1, endLine).join("\n").trim();
    return {
      ordinal,
      slug: slugify(heading.heading),
      heading: heading.heading,
      level: heading.level,
      startLine: heading.line + 1,
      endLine,
      content,
      contentHash: sha256(content),
    };
  });
}

function extractCitations(content: string): string[] {
  const found = new Set<string>();
  for (const match of content.matchAll(/\[\[([a-z0-9][a-z0-9-]*)\]\]/gi)) {
    const token = match[1];
    if (token) found.add(token.toLowerCase());
  }
  return [...found].sort();
}

function artifactEndpoint(artifactId: string): GraphEdge["source"] {
  return { kind: "artifact", type: "artifact", slug: artifactId };
}

function edgeKey(edge: GraphEdge): string {
  return [
    edge.label,
    edge.source.kind,
    edge.source.type,
    edge.source.slug,
    edge.target.kind,
    edge.target.type,
    edge.target.slug,
  ].join("\0");
}

function listProp(props: ItemProps, key: string): string[] {
  const value = props[key];
  return Array.isArray(value) ? value : [];
}

function textProp(props: ItemProps, key: string): string {
  const value = props[key];
  return typeof value === "string" ? value : "";
}

function targetSlug(value: string): string | undefined {
  if (!value.trim()) return undefined;
  return slugify(value);
}

function asList(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function stringList(value: unknown): string[] {
  return asList(value).map((entry) => text(entry));
}

function text(value: unknown, fallback = ""): string {
  return value == null ? fallback : String(value);
}

function slugify(value: string): string {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "item";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
