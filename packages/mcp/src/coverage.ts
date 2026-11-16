import type { GraphItem } from "@caidlc/core";

type Brief = { slug: string; title: string };

type UnknownRef = { kind: string; from: string; ref: string };

/**
 * Coverage over the current typed items.
 * A story covers a requirement, a story map names stories, and component
 * dependencies form a graph. unitSlug narrows the story and contract view.
 */
export function coverageReport(items: readonly GraphItem[], unitSlug?: string): Record<string, unknown> {
  const byLabel = (label: string) => items.filter((item) => item.label === label);
  const requirements = byLabel("Requirement");
  const stories = byLabel("Story");
  const mappings = byLabel("StoryMapEntry");
  const contracts = byLabel("Contract");
  const components = byLabel("Component");

  const storySlugs = new Set(stories.map((item) => item.slug));
  const requirementSlugs = new Set(requirements.map((item) => item.slug));
  const componentSlugs = new Set(components.map((item) => item.slug));

  const coveredRequirements = new Set(stories.flatMap((item) => refSlugs(item, "covers")));
  const uncovered = requirements.filter((item) => !coveredRequirements.has(item.slug));
  const uncoveredMustHave = uncovered.filter((item) => textProp(item, "priority").toLowerCase().startsWith("must"));
  const mappedStories = new Set(mappings.flatMap((item) => refSlugs(item, "stories")));
  const unmappedStories = stories.filter((item) => !mappedStories.has(item.slug));

  const unknownReferences: UnknownRef[] = [];
  for (const story of stories) {
    for (const ref of listProp(story, "covers")) {
      if (!matchesSlug(requirementSlugs, ref)) {
        unknownReferences.push({ kind: "story-covers-unknown-requirement", from: story.slug, ref });
      }
    }
  }
  for (const mapping of mappings) {
    for (const ref of listProp(mapping, "stories")) {
      if (!matchesSlug(storySlugs, ref)) {
        unknownReferences.push({ kind: "mapping-references-unknown-story", from: mapping.slug, ref });
      }
    }
  }
  for (const component of components) {
    for (const ref of listProp(component, "depends_on")) {
      if (!matchesSlug(componentSlugs, ref)) {
        unknownReferences.push({ kind: "component-depends-unknown-component", from: component.slug, ref });
      }
    }
  }

  const report: Record<string, unknown> = {
    counts: {
      requirements: requirements.length,
      stories: stories.length,
      mappings: mappings.length,
      contracts: contracts.length,
      components: components.length,
    },
    uncoveredRequirements: uncovered.map(brief),
    uncoveredMustHave: uncoveredMustHave.map(brief),
    unmappedStories: unmappedStories.map(brief),
    unknownReferences,
    componentCycles: componentCycles(components, componentSlugs),
  };

  if (unitSlug !== undefined) {
    const unitStoryIds = new Set(
      mappings.filter((item) => textProp(item, "unit") === unitSlug).flatMap((item) => refSlugs(item, "stories")),
    );
    report.unit = {
      slug: unitSlug,
      stories: stories.filter((item) => unitStoryIds.has(item.slug)).map(brief),
      storyIds: [...unitStoryIds].sort(),
      contracts: contracts
        .filter((item) => textProp(item, "provider") === unitSlug || listProp(item, "consumers").includes(unitSlug))
        .map((item) => ({
          slug: item.slug,
          title: item.title,
          role: textProp(item, "provider") === unitSlug ? "provides" : "consumes",
          provider: textProp(item, "provider"),
          consumers: listProp(item, "consumers"),
        })),
    };
  }
  return report;
}

function componentCycles(components: readonly GraphItem[], componentSlugs: ReadonlySet<string>): string[] {
  const deps = new Map(
    components.map((item) => [
      item.slug,
      refSlugs(item, "depends_on").filter((dependency) => componentSlugs.has(dependency)),
    ]),
  );
  const remaining = new Set(deps.keys());
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const slug of remaining) {
      const outgoing = deps.get(slug) ?? [];
      if (outgoing.every((dependency) => !remaining.has(dependency))) {
        remaining.delete(slug);
        progressed = true;
      }
    }
  }
  return [...remaining].sort();
}

function brief(item: GraphItem): Brief {
  return { slug: item.slug, title: item.title };
}

function refSlugs(item: GraphItem, key: string): string[] {
  return listProp(item, key).flatMap((value) => {
    const slug = slugify(value);
    return slug ? [slug] : [];
  });
}

function matchesSlug(slugs: ReadonlySet<string>, ref: string): boolean {
  if (slugs.has(ref)) return true;
  const slug = slugify(ref);
  return slug !== undefined && slugs.has(slug);
}

function listProp(item: GraphItem, key: string): string[] {
  const value = item.props[key];
  return Array.isArray(value) ? value : [];
}

function textProp(item: GraphItem, key: string): string {
  const value = item.props[key];
  return typeof value === "string" ? value : "";
}

function slugify(value: string): string | undefined {
  const slug = value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || undefined;
}
