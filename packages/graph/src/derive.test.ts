import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { GraphEdge } from "@caidlc/core";
import { deriveDocument, projectionEdges, type ProjectionItem } from "./derive.js";

const requirementsId = "11111111-1111-4111-8111-111111111111";
const decisionsId = "22222222-2222-4222-8222-222222222222";

test("h1 is ignored and h2 through h6 become sections", () => {
  const body = "# Title\n\nintro\n\n## Need\n\nbody\n\n###### Deep\n\nend\n";
  const derived = deriveDocument(body);
  assert.deepEqual(
    derived.sections.map((section) => ({
      heading: section.heading,
      level: section.level,
      slug: section.slug,
      startLine: section.startLine,
      endLine: section.endLine,
      content: section.content,
    })),
    [
      { heading: "Need", level: 2, slug: "need", startLine: 5, endLine: 8, content: "body" },
      { heading: "Deep", level: 6, slug: "deep", startLine: 9, endLine: 12, content: "end" },
    ],
  );
  assert.equal(derived.sections[0]?.contentHash, sha256("body"));
  assert.equal(derived.contentHash, sha256(body));
  assert.deepEqual(derived.items, []);
});

test("prose and an unregistered fence store no items", () => {
  const derived = deriveDocument("# Note\n\nHello.\n\n```yaml\ntitle: hello\n```\n");
  assert.deepEqual(derived.items, []);
  assert.deepEqual(derived.artifactTypes, []);
  assert.deepEqual(derived.citations, []);
});

test("registered fences become typed items and citations use the type name", () => {
  const derived = deriveDocument(`## Requirements

\`\`\`yaml
requirements:
  - id: req-login
    title: User can log in
    statement: Registered users authenticate.
    acceptance_criteria: no
\`\`\`

\`\`\`yaml
requirements:
  - id: req-lock
    title: Lock the account
\`\`\`

## Stories

See [[STORIES]] and [[unit-of-work-story-map]].

\`\`\`yaml
stories:
  - id: story-login
    title: User logs in
    persona: Registered User
    covers: [req-login, req-missing]
    depends_on: []
personas:
  - name: Registered User
    role: Customer
    goals: [Sign in]
components:
  - id: auth-service
    name: Auth Service
    depends_on: [user-store]
  - id: user-store
    title: User Store
mappings:
  - id: map-auth
    unit: auth
    stories: [story-login, story-missing]
contracts:
  - id: contract-auth-api
    title: Auth session API
    provider: auth
    consumers: [billing]
    kind: api
\`\`\`
`);

  assert.deepEqual(derived.artifactTypes, [
    "components",
    "personas",
    "requirements",
    "stories",
    "unit-of-work-dependency",
    "unit-of-work-story-map",
  ]);
  assert.deepEqual(derived.citations, ["stories", "unit-of-work-story-map"]);
  const requirement = derived.items.find((item) => item.slug === "req-login");
  assert.equal(requirement?.type, "requirements");
  assert.equal(requirement?.props.description, "Registered users authenticate.");
  assert.deepEqual(requirement?.props.acceptance_criteria, []);
  assert.equal(derived.items.filter((item) => item.type === "requirements").map((item) => item.ordinal).join(","), "0,1");
  assert.equal(derived.items.find((item) => item.type === "personas")?.title, "Registered User");
  assert.equal(derived.items.find((item) => item.type === "unit-of-work-story-map")?.label, "StoryMapEntry");
  assert.equal(derived.items.find((item) => item.type === "unit-of-work-dependency")?.label, "Contract");
  assert.deepEqual(derived.items.find((item) => item.type === "unit-of-work-dependency")?.props.consumers, [
    "billing",
  ]);

  const edges = projectionEdges({
    heads: [{ artifactId: requirementsId, artifactTypes: derived.artifactTypes, citations: derived.citations }],
    sections: derived.sections.map((section) => ({ artifactId: requirementsId, ordinal: section.ordinal, slug: section.slug })),
    items: derived.items.map((item) => ({ ...item, artifactId: requirementsId })),
  });
  assert.deepEqual(labels(edges, "COVERS"), ["requirements:req-login"]);
  assert.deepEqual(labels(edges, "FOR_PERSONA"), ["personas:registered-user"]);
  assert.deepEqual(labels(edges, "DEPENDS_ON"), ["components:user-store"]);
  assert.deepEqual(labels(edges, "IMPLEMENTS"), ["stories:story-login"]);
  assert.equal(edges.some((edge) => edge.label === "CITES"), false);
  assert.equal(
    edges.some(
      (edge) =>
        edge.label === "HAS_SECTION" &&
        edge.target.slug === `${requirementsId}:0:requirements`,
    ),
    true,
  );
  const derivedFrom = edges.filter((edge) => edge.label === "DERIVED_FROM" && edge.source.slug === "req-login");
  assert.deepEqual(derivedFrom.map((edge) => edge.target.slug), [requirementsId]);
});

test("a missing target is omitted and a citation uses the other artifact's type", () => {
  const story: ProjectionItem = {
    artifactId: requirementsId,
    type: "stories",
    slug: "story-login",
    props: { persona: "missing-persona", covers: ["req-missing"], depends_on: ["story-missing"] },
  };
  const forward = projectionEdges({
    heads: [
      { artifactId: requirementsId, artifactTypes: ["requirements"], citations: ["stories", "mappings"] },
      { artifactId: decisionsId, artifactTypes: ["stories"], citations: [] },
    ],
    sections: [],
    items: [story],
  });
  const backward = projectionEdges({
    heads: [
      { artifactId: decisionsId, artifactTypes: ["stories"], citations: [] },
      { artifactId: requirementsId, artifactTypes: ["requirements"], citations: ["stories", "mappings"] },
    ],
    sections: [],
    items: [story],
  });
  assert.deepEqual(forward, backward);
  assert.deepEqual(
    forward.map((edge) => edge.label),
    ["CITES", "DERIVED_FROM", "HAS_ITEM"],
  );
  assert.equal(forward.find((edge) => edge.label === "CITES")?.target.slug, decisionsId);

  const storyMap = projectionEdges({
    heads: [
      { artifactId: requirementsId, artifactTypes: ["requirements"], citations: ["unit-of-work-story-map"] },
      { artifactId: decisionsId, artifactTypes: ["unit-of-work-story-map"], citations: [] },
    ],
    sections: [],
    items: [],
  });
  assert.deepEqual(storyMap.map((edge) => edge.label), ["CITES"]);

  const self = projectionEdges({
    heads: [{ artifactId: requirementsId, artifactTypes: ["stories"], citations: ["stories"] }],
    sections: [],
    items: [],
  });
  assert.deepEqual(self, []);
});

test("an explicit artifact link is kept when both heads are current", () => {
  const edges = projectionEdges({
    heads: [
      { artifactId: requirementsId, artifactTypes: [], citations: [] },
      { artifactId: decisionsId, artifactTypes: [], citations: [] },
    ],
    sections: [],
    items: [],
    links: [
      { fromArtifactId: requirementsId, toArtifactId: decisionsId, edge: "PRODUCES" },
      { fromArtifactId: requirementsId, toArtifactId: "missing-head", edge: "CONSUMES" },
      { fromArtifactId: requirementsId, toArtifactId: decisionsId, edge: "CITES" },
    ],
  });
  assert.deepEqual(
    edges.map((edge) => edge.label),
    ["PRODUCES"],
  );
  assert.equal(edges[0]?.source.slug, requirementsId);
  assert.equal(edges[0]?.target.slug, decisionsId);
});

test("an empty registered list still records the type", () => {
  const derived = deriveDocument("```yaml\nstories: []\n```\n");
  assert.deepEqual(derived.artifactTypes, ["stories"]);
  assert.deepEqual(derived.items, []);
});

test("invalid YAML in a fence fails the projection", () => {
  assert.throws(() => deriveDocument("```yaml\nrequirements: [\n```\n"), /Invalid structured block/);
});

test("a registered list of scalars fails the projection", () => {
  assert.throws(
    () => deriveDocument("```yaml\nrequirements:\n  - just a string\n```\n"),
    /item is not an object/,
  );
});

function labels(edges: readonly GraphEdge[], label: GraphEdge["label"]): string[] {
  return edges
    .filter((edge) => edge.label === label)
    .map((edge) => `${edge.target.type}:${edge.target.slug}`)
    .sort();
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
