import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { PLAN_REPOSITORY, planDigest, planPinSchema, type PlanFile, type PlanPin } from "@caidlc/core";
import { z } from "zod";

const pinMetaSchema = z.object({
  repository: z.literal(PLAN_REPOSITORY),
  commit: z.string().regex(/^[0-9a-f]{40}$/),
});

const stagePath =
  /^core\/aidlc-common\/stages\/(?:initialization|ideation|inception|construction|operation)\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const scopePath = /^core\/scopes\/aidlc-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;
const agentPath = /^core\/agents\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const sensorPath = /^core\/sensors\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const knowledgePath = /^core\/knowledge\/[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const skillPath = /^core\/skills\/[A-Za-z0-9][A-Za-z0-9._-]*\/SKILL\.md$/;
const templatePath = /^core\/templates\/[A-Za-z0-9][A-Za-z0-9._-]*\.md$/;
const memoryPath = /^core\/memory\/(?:org|team|project)\.md$|^core\/memory\/phases\/[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

const planTrees: { parts: string[]; accept: RegExp }[] = [
  { parts: ["core", "aidlc-common", "stages"], accept: stagePath },
  { parts: ["core", "scopes"], accept: scopePath },
  { parts: ["core", "agents"], accept: agentPath },
  { parts: ["core", "sensors"], accept: sensorPath },
  { parts: ["core", "knowledge"], accept: knowledgePath },
  { parts: ["core", "skills"], accept: skillPath },
  { parts: ["core", "templates"], accept: templatePath },
  { parts: ["core", "memory"], accept: memoryPath },
];

/** Checkout of the pinned aidlc-workflows core named by vendor/aidlc-workflows/pin.json. */
export function vendoredPlanRoot(): string {
  return fileURLToPath(new URL("../../../vendor/aidlc-workflows/", import.meta.url));
}

/** Read the methodology files the baseline compiler reads, and bind them to the commit in pin.json. */
export function loadPlan(root: string): PlanPin {
  const meta = pinMetaSchema.parse(JSON.parse(readFileSync(join(root, "pin.json"), "utf8")));
  const files = planTrees.flatMap((tree) => readTree(root, join(root, ...tree.parts), tree.accept));
  if (!files.some((file) => file.path.startsWith("core/aidlc-common/stages/"))) {
    throw new Error(`No stage files under ${root}`);
  }
  if (!files.some((file) => file.path.startsWith("core/scopes/"))) {
    throw new Error(`No scope files under ${root}`);
  }
  return planPinSchema.parse({
    repository: meta.repository,
    commit: meta.commit,
    digest: planDigest(files),
    files,
  });
}

function readTree(root: string, dir: string, accept: RegExp): PlanFile[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    throw new Error(`Missing aidlc-workflows plan directory ${dir}`, { cause: error });
  }
  const files: PlanFile[] = [];
  for (const entry of entries) {
    const absolute = join(dir, entry.name);
    if (entry.isSymbolicLink()) {
      throw new Error(`Plan path is a link: ${absolute}`);
    }
    if (entry.isDirectory()) {
      files.push(...readTree(root, absolute, accept));
      continue;
    }
    if (!entry.isFile()) {
      throw new Error(`Plan path is not a file: ${absolute}`);
    }
    const path = relative(root, absolute).split("\\").join("/");
    if (!accept.test(path)) {
      throw new Error(`Plan file is outside the aidlc-workflows core plan: ${path}`);
    }
    files.push({ path, body: readFileSync(absolute, "utf8") });
  }
  return files;
}
