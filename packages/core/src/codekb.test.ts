import assert from "node:assert/strict";
import test from "node:test";
import { codekbDocumentSchema, codekbRepoSchema, codekbSlugs, codekbStoreSchema, focusCodekb } from "./index.js";

const spaceId = "11111111-1111-4111-8111-111111111111";
const intentId = "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c";

function documents(body = "recorded"): { slug: (typeof codekbSlugs)[number]; body: string }[] {
  return codekbSlugs.map((slug) => ({ slug, body: `${slug}\n${body}\n` }));
}

test("a code knowledge base is the nine documents", () => {
  const store = codekbStoreSchema.parse({
    spaceId,
    repo: "api",
    generation: 1,
    intentId,
    executionId: "run_1",
    stageInstanceId: "run_1:reverse-engineering",
    documents: documents(),
  });
  assert.equal(store.documents.length, 9);
  assert.equal(store.documents[0]?.slug, "business-overview");
});

test("a partial or repeated set is rejected", () => {
  const nine = documents();
  assert.equal(
    codekbStoreSchema.safeParse({
      spaceId,
      repo: "api",
      generation: 1,
      intentId,
      executionId: "run_1",
      stageInstanceId: "run_1:reverse-engineering",
      documents: nine.slice(0, 8),
    }).success,
    false,
  );
  const repeated = nine.map((document, index) => (index === 8 ? { ...document, slug: nine[0]?.slug } : document));
  assert.equal(
    codekbStoreSchema.safeParse({
      spaceId,
      repo: "api",
      generation: 1,
      intentId,
      executionId: "run_1",
      stageInstanceId: "run_1:reverse-engineering",
      documents: repeated,
    }).success,
    false,
  );
  assert.equal(codekbDocumentSchema.safeParse({ slug: "business-overview", body: "" }).success, false);
  assert.equal(codekbDocumentSchema.safeParse({ slug: "readme", body: "no" }).success, false);
});

test("publish leaves an unchanged document in place and replaces only a changed one", () => {
  const stored = codekbSlugs.map((slug) => ({ slug, body: `${slug} stored` }));
  const architecture = stored.find((document) => document.slug === "architecture");
  const business = stored.find((document) => document.slug === "business-overview");
  assert.ok(architecture);
  assert.ok(business);
  const unchanged = focusCodekb(stored, stored);
  assert.equal(unchanged.complete, true);
  if (!unchanged.complete) return;
  assert.equal(unchanged.changed, false);
  const keptArchitecture = unchanged.documents.find((document) => document.slug === "architecture");
  assert.equal(keptArchitecture?.changed, false);
  assert.equal(keptArchitecture?.body, architecture.body);

  const staged = stored.map((document) =>
    document.slug === "architecture" ? { slug: document.slug, body: "architecture replaced" } : document,
  );
  const merged = focusCodekb(stored, staged);
  assert.equal(merged.complete, true);
  if (!merged.complete) return;
  assert.equal(merged.changed, true);
  const replaced = merged.documents.find((document) => document.slug === "architecture");
  const still = merged.documents.find((document) => document.slug === "business-overview");
  assert.equal(replaced?.changed, true);
  assert.equal(replaced?.body, "architecture replaced");
  assert.equal(still?.changed, false);
  assert.equal(still?.body, business.body);

  const incomplete = focusCodekb(stored, stored.slice(0, 8));
  assert.deepEqual(incomplete, { complete: false });
});

test("a repository name is one path segment", () => {
  assert.equal(codekbRepoSchema.safeParse("api").success, true);
  assert.equal(codekbRepoSchema.safeParse("../api").success, false);
  assert.equal(codekbRepoSchema.safeParse("a/b").success, false);
  assert.equal(codekbRepoSchema.safeParse("").success, false);
});
