export type Frontmatter = {
  scalars: Record<string, string>;
  lists: Record<string, string[]>;
};

/** Read the scalar fields and scalar lists a stage or scope declares. Nested maps are ignored. */
export function readFrontmatter(body: string): Frontmatter {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body);
  const text = match?.[1];
  if (text === undefined) {
    throw new Error("Missing frontmatter");
  }
  const scalars: Record<string, string> = {};
  const lists: Record<string, string[]> = {};
  let listKey: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const field = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (field) {
      const key = field[1];
      const value = (field[2] ?? "").trim();
      if (!key) {
        continue;
      }
      listKey = null;
      if (value === "[]") {
        lists[key] = [];
        continue;
      }
      if (value === "") {
        listKey = key;
        lists[key] = [];
        continue;
      }
      scalars[key] = value;
      continue;
    }
    if (!listKey) {
      continue;
    }
    const item = /^\s+-\s+(\S+)\s*$/.exec(line);
    const name = item?.[1];
    if (!name || name.includes(":")) {
      delete lists[listKey];
      listKey = null;
      continue;
    }
    lists[listKey]?.push(name);
  }
  return { scalars, lists };
}

/** Artifact names listed under consumes. Those items are maps, so readFrontmatter leaves them out. */
export function consumedArtifacts(body: string): string[] {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body);
  const text = match?.[1];
  if (text === undefined) {
    return [];
  }
  const names: string[] = [];
  let inConsumes = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^[A-Za-z0-9_]+:/.test(line)) {
      inConsumes = /^consumes:\s*$/.test(line);
      continue;
    }
    if (!inConsumes) {
      continue;
    }
    const item = /^\s+-\s+artifact:\s+(\S+)\s*$/.exec(line);
    const name = item?.[1];
    if (name) {
      names.push(name);
    }
  }
  return names;
}
