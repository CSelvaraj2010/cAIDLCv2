import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import {
  artifactSchema,
  graphCurrentSchema,
  graphEdgeLabelSchema,
  graphLinkSchema,
  graphProjectionSchema,
  type Artifact,
  type Graph,
  type GraphCurrent,
  type GraphEdge,
  type GraphLink,
  type GraphProjection,
} from "@caidlc/core";
import {
  deriveDocument,
  projectionEdges,
  type ItemProps,
  type ProjectionHead,
  type ProjectionItem,
  type ProjectionSection,
} from "./derive.js";
import { graphSchemaSql } from "./schema.js";

type HeadRow = {
  artifact_id: string;
  artifact_types: string[] | null;
  citations: string[] | null;
};

type SectionRow = {
  artifact_id: string;
  ordinal: number;
  slug: string;
  heading: string;
  level: number;
  start_line: number;
  end_line: number;
  content: string;
  content_hash: string;
};

type ItemRow = {
  artifact_id: string;
  item_type: string;
  slug: string;
  label: string;
  title: string;
  ordinal: number;
  props: unknown;
};

type EdgeRow = {
  source_kind: string;
  source_type: string;
  source_slug: string;
  label: string;
  target_kind: string;
  target_type: string;
  target_slug: string;
};

type ArtifactRow = {
  session_id: string;
  version: number;
  superseded_at: Date | string | null;
};

export class PostgresGraph implements Graph {
  constructor(private readonly pool: Pool) {}

  async migrate(): Promise<void> {
    await this.pool.query(graphSchemaSql);
  }

  async project(input: Artifact): Promise<GraphProjection> {
    const artifact = artifactSchema.parse(input);
    const derived = deriveDocument(artifact.body);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const locked = await client.query("select id from sessions where id = $1 for update", [artifact.sessionId]);
      if (locked.rowCount === 0) {
        throw new Error(`Unknown session ${artifact.sessionId}`);
      }
      const stored = await client.query<ArtifactRow>(
        "select session_id, version, superseded_at from artifacts where id = $1 for update",
        [artifact.id],
      );
      const row = stored.rows[0];
      if (!row) {
        throw new Error(`Unknown artifact ${artifact.id}`);
      }
      if (row.session_id !== artifact.sessionId || row.version !== artifact.version) {
        throw new Error(`Artifact ${artifact.id} does not match the stored document`);
      }
      if (row.superseded_at !== null) {
        throw new Error(`Artifact ${artifact.id} is not current`);
      }

      await retireSuperseded(client, artifact.sessionId);
      await upsertHead(client, artifact, derived);
      await replaceChildren(client, artifact, derived);
      const edges = await replaceEdges(client, artifact.sessionId);
      await client.query("commit");
      return graphProjectionSchema.parse({
        sections: derived.sections.length,
        items: derived.items.length,
        edges: edges.length,
      });
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }

  async retire(intentId: string): Promise<void> {
    const intent = graphCurrentSchema.shape.intentId.parse(intentId);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      await retireSuperseded(client, intent);
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async current(intentId: string): Promise<GraphCurrent> {
    const intent = graphCurrentSchema.shape.intentId.parse(intentId);
    const sections = await this.pool.query<SectionRow>(
      `select section.artifact_id, section.ordinal, section.slug, section.heading, section.level,
              section.start_line, section.end_line, section.content, section.content_hash
       from graph_sections section
       join graph_heads head
         on head.artifact_id = section.artifact_id and head.version = section.version
       where head.intent_id = $1
         and head.superseded_at is null
         and section.superseded_at is null
       order by section.artifact_id, section.ordinal`,
      [intent],
    );
    const items = await this.pool.query<ItemRow>(
      `select item.artifact_id, item.item_type, item.slug, item.label, item.title, item.ordinal, item.props
       from graph_items item
       join graph_heads head
         on head.artifact_id = item.artifact_id and head.version = item.version
       where head.intent_id = $1
         and head.superseded_at is null
         and item.superseded_at is null
       order by item.artifact_id, item.item_type, item.ordinal`,
      [intent],
    );
    const edges = await this.pool.query<EdgeRow>(
      `select source_kind, source_type, source_slug, label, target_kind, target_type, target_slug
       from graph_edges
       where intent_id = $1 and superseded_at is null
       order by label, source_kind, source_type, source_slug, target_kind, target_type, target_slug`,
      [intent],
    );
    return graphCurrentSchema.parse({
      intentId: intent,
      sections: sections.rows.map((section) => ({
        artifactId: section.artifact_id,
        ordinal: section.ordinal,
        slug: section.slug,
        heading: section.heading,
        level: section.level,
        startLine: section.start_line,
        endLine: section.end_line,
        content: section.content,
        contentHash: section.content_hash,
      })),
      items: items.rows.map((item) => ({
        artifactId: item.artifact_id,
        type: item.item_type,
        label: item.label,
        slug: item.slug,
        title: item.title,
        ordinal: item.ordinal,
        props: propsFromJson(item.props),
      })),
      edges: edges.rows.map((edge) => ({
        source: { kind: edge.source_kind, type: edge.source_type, slug: edge.source_slug },
        label: edge.label,
        target: { kind: edge.target_kind, type: edge.target_type, slug: edge.target_slug },
      })),
    });
  }

  async check(body: string): Promise<void> {
    deriveDocument(body);
  }

  async link(input: GraphLink): Promise<void> {
    const link = graphLinkSchema.parse(input);
    const client = await this.pool.connect();
    try {
      await client.query("begin");
      const locked = await client.query("select id from sessions where id = $1 for update", [link.intentId]);
      if (locked.rowCount === 0) {
        throw new Error(`Unknown session ${link.intentId}`);
      }
      const from = await currentStageId(client, link.intentId, link.fromStage);
      const to = await currentStageId(client, link.intentId, link.toStage);
      if (!from) throw new Error(`Unknown artifact ${link.fromStage}`);
      if (!to) throw new Error(`Unknown artifact ${link.toStage}`);
      await client.query(
        `insert into graph_links (intent_id, from_stage, edge, to_stage)
         values ($1, $2, $3, $4)
         on conflict do nothing`,
        [link.intentId, link.fromStage, link.edge, link.toStage],
      );
      await retireSuperseded(client, link.intentId);
      await replaceEdges(client, link.intentId);
      await client.query("commit");
    } catch (error) {
      await rollback(client);
      throw error;
    } finally {
      client.release();
    }
  }
}

async function currentStageId(client: PoolClient, intentId: string, stage: string): Promise<string | undefined> {
  const result = await client.query<{ id: string }>(
    `select id from artifacts
     where session_id = $1 and stage = $2 and superseded_at is null
     for update`,
    [intentId, stage],
  );
  return result.rows[0]?.id;
}

async function replaceEdges(client: PoolClient, intentId: string): Promise<GraphEdge[]> {
  await client.query(
    "update graph_edges set superseded_at = now() where intent_id = $1 and superseded_at is null",
    [intentId],
  );
  const projection = await loadProjection(client, intentId);
  const links = await client.query<{ from_id: string; to_id: string; edge: string }>(
    `select source.id as from_id, target.id as to_id, link.edge
     from graph_links as link
     join artifacts as source
       on source.session_id = link.intent_id
      and source.stage = link.from_stage
      and source.superseded_at is null
     join artifacts as target
       on target.session_id = link.intent_id
      and target.stage = link.to_stage
      and target.superseded_at is null
     where link.intent_id = $1`,
    [intentId],
  );
  const edges = projectionEdges({
    ...projection,
    links: links.rows.map((row) => ({
      fromArtifactId: row.from_id,
      toArtifactId: row.to_id,
      edge: graphEdgeLabelSchema.parse(row.edge),
    })),
  });
  for (const edge of edges) {
    await client.query(
      `insert into graph_edges (
         id, intent_id, source_kind, source_type, source_slug, label, target_kind, target_type, target_slug
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        randomUUID(),
        intentId,
        edge.source.kind,
        edge.source.type,
        edge.source.slug,
        edge.label,
        edge.target.kind,
        edge.target.type,
        edge.target.slug,
      ],
    );
  }
  return edges;
}

async function retireSuperseded(client: PoolClient, intentId: string): Promise<void> {
  await client.query(
    `update graph_sections as section
     set superseded_at = now()
     where section.superseded_at is null
       and exists (
         select 1
         from graph_heads as head
         join artifacts as artifact on artifact.id = head.artifact_id
         where head.intent_id = $1
           and head.superseded_at is null
           and head.artifact_id = section.artifact_id
           and head.version = section.version
           and artifact.superseded_at is not null
       )`,
    [intentId],
  );
  await client.query(
    `update graph_items as item
     set superseded_at = now()
     where item.superseded_at is null
       and exists (
         select 1
         from graph_heads as head
         join artifacts as artifact on artifact.id = head.artifact_id
         where head.intent_id = $1
           and head.superseded_at is null
           and head.artifact_id = item.artifact_id
           and head.version = item.version
           and artifact.superseded_at is not null
       )`,
    [intentId],
  );
  await client.query(
    `update graph_heads as head
     set superseded_at = now()
     from artifacts as artifact
     where head.artifact_id = artifact.id
       and head.intent_id = $1
       and head.superseded_at is null
       and artifact.superseded_at is not null`,
    [intentId],
  );
}

async function upsertHead(
  client: PoolClient,
  artifact: Artifact,
  derived: ReturnType<typeof deriveDocument>,
): Promise<void> {
  const current = await client.query<{ version: number }>(
    "select version from graph_heads where artifact_id = $1 and superseded_at is null for update",
    [artifact.id],
  );
  const head = current.rows[0];
  if (head && head.version !== artifact.version) {
    await client.query(
      `update graph_sections set superseded_at = now()
       where artifact_id = $1 and version = $2 and superseded_at is null`,
      [artifact.id, head.version],
    );
    await client.query(
      `update graph_items set superseded_at = now()
       where artifact_id = $1 and version = $2 and superseded_at is null`,
      [artifact.id, head.version],
    );
    await client.query(
      `update graph_heads set superseded_at = now()
       where artifact_id = $1 and version = $2 and superseded_at is null`,
      [artifact.id, head.version],
    );
  }
  if (head && head.version === artifact.version) {
    await client.query("delete from graph_sections where artifact_id = $1 and version = $2", [
      artifact.id,
      artifact.version,
    ]);
    await client.query("delete from graph_items where artifact_id = $1 and version = $2", [
      artifact.id,
      artifact.version,
    ]);
    await client.query(
      `update graph_heads
       set artifact_types = $3::text[], citations = $4::text[], content_hash = $5,
           execution_id = $6, stage_instance_id = $7, superseded_at = null
       where artifact_id = $1 and version = $2`,
      [
        artifact.id,
        artifact.version,
        derived.artifactTypes,
        derived.citations,
        derived.contentHash,
        artifact.executionId,
        artifact.stageInstanceId,
      ],
    );
    return;
  }
  await client.query(
    `insert into graph_heads (
       artifact_id, version, intent_id, artifact_types, citations, content_hash, execution_id, stage_instance_id
     ) values ($1, $2, $3, $4::text[], $5::text[], $6, $7, $8)`,
    [
      artifact.id,
      artifact.version,
      artifact.sessionId,
      derived.artifactTypes,
      derived.citations,
      derived.contentHash,
      artifact.executionId,
      artifact.stageInstanceId,
    ],
  );
}

async function replaceChildren(
  client: PoolClient,
  artifact: Artifact,
  derived: ReturnType<typeof deriveDocument>,
): Promise<void> {
  for (const section of derived.sections) {
    await client.query(
      `insert into graph_sections (
         artifact_id, version, ordinal, slug, heading, level, start_line, end_line, content, content_hash
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        artifact.id,
        artifact.version,
        section.ordinal,
        section.slug,
        section.heading,
        section.level,
        section.startLine,
        section.endLine,
        section.content,
        section.contentHash,
      ],
    );
  }
  for (const item of derived.items) {
    await client.query(
      `insert into graph_items (
         artifact_id, version, ordinal, item_type, slug, label, title, props
       ) values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
      [
        artifact.id,
        artifact.version,
        item.ordinal,
        item.type,
        item.slug,
        item.label,
        item.title,
        JSON.stringify(item.props),
      ],
    );
  }
}

async function loadProjection(
  client: Pool | PoolClient,
  intentId: string,
): Promise<{ heads: ProjectionHead[]; sections: ProjectionSection[]; items: ProjectionItem[] }> {
  const heads = await client.query<HeadRow>(
    `select artifact_id, artifact_types, citations
     from graph_heads
     where intent_id = $1 and superseded_at is null
     order by artifact_id`,
    [intentId],
  );
  const sections = await client.query<{ artifact_id: string; ordinal: number; slug: string }>(
    `select section.artifact_id, section.ordinal, section.slug
     from graph_sections section
     join graph_heads head
       on head.artifact_id = section.artifact_id and head.version = section.version
     where head.intent_id = $1
       and head.superseded_at is null
       and section.superseded_at is null
     order by section.artifact_id, section.ordinal`,
    [intentId],
  );
  const items = await client.query<{ artifact_id: string; item_type: string; slug: string; props: unknown }>(
    `select item.artifact_id, item.item_type, item.slug, item.props
     from graph_items item
     join graph_heads head
       on head.artifact_id = item.artifact_id and head.version = item.version
     where head.intent_id = $1
       and head.superseded_at is null
       and item.superseded_at is null`,
    [intentId],
  );
  return {
    heads: heads.rows.map((head) => ({
      artifactId: head.artifact_id,
      artifactTypes: head.artifact_types ?? [],
      citations: head.citations ?? [],
    })),
    sections: sections.rows.map((section) => ({
      artifactId: section.artifact_id,
      ordinal: section.ordinal,
      slug: section.slug,
    })),
    items: items.rows.map((item) => ({
      artifactId: item.artifact_id,
      type: item.item_type,
      slug: item.slug,
      props: propsFromJson(item.props),
    })),
  };
}

function propsFromJson(value: unknown): ItemProps {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const props: ItemProps = {};
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === "string") props[key] = entry;
    else if (Array.isArray(entry) && entry.every((item) => typeof item === "string")) props[key] = entry;
  }
  return props;
}

async function rollback(client: PoolClient): Promise<void> {
  try {
    await client.query("rollback");
  } catch {
    // The connection is released either way. The original error is the one to throw.
  }
}
