import { createHash } from "node:crypto";
import { z } from "zod";

/** Practice headings a kept learning may land under. The person does not pick one. */
export const learningHeadings = ["Corrections", "Testing Posture", "Forbidden"] as const;

export const learningHeadingSchema = z.enum(learningHeadings);

export type LearningHeading = z.infer<typeof learningHeadingSchema>;

/** Diary headings the empty check reads. A comment under one of them is not an entry. */
export const diaryEntryHeadings = ["Interpretations", "Deviations", "Tradeoffs", "Open questions"] as const;

export const learningChoices = ["project", "team", "no"] as const;

export const learningChoiceSchema = z.enum(learningChoices);

export type LearningChoice = z.infer<typeof learningChoiceSchema>;

const stageIdSchema = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);

/** One line, in the person's words. A comment marker would forge the dedup tag. */
export const learningTextSchema = z
  .string()
  .trim()
  .min(1)
  .max(500)
  .refine((value) => !/[\r\n]/.test(value) && !value.includes("<!--"), "A learning is one line");

export const learnedOnSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const candidateIdSchema = z.string().regex(/^c[0-9a-f]{12}$/);

export const learningCandidateSchema = z.object({
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
  stageId: stageIdSchema,
  candidateId: candidateIdSchema,
  heading: learningHeadingSchema,
  text: learningTextSchema,
});

export type LearningCandidate = z.infer<typeof learningCandidateSchema>;

export const learningProposalSchema = learningCandidateSchema.omit({ candidateId: true });

export type LearningProposal = z.infer<typeof learningProposalSchema>;

export const learningSelectionSchema = z.object({
  candidateId: candidateIdSchema,
  choice: learningChoiceSchema,
});

export type LearningSelection = z.infer<typeof learningSelectionSchema>;

/** One answer names every correction. project and team keep it. no keeps nothing. */
export const learningAnswerSchema = z.object({
  selections: z.array(learningSelectionSchema).min(1),
});

export type LearningAnswer = z.infer<typeof learningAnswerSchema>;

export const practiceAppendSchema = z.object({
  spaceId: z.string().uuid(),
  file: z.enum(["team.md", "project.md"]),
  heading: learningHeadingSchema,
  text: learningTextSchema,
  intentId: z.string().uuid(),
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
  stageId: stageIdSchema,
  learnedOn: learnedOnSchema,
});

export type PracticeAppend = z.infer<typeof practiceAppendSchema>;

export type LearningKeep =
  | { candidateId: string; choice: "no" }
  | {
      candidateId: string;
      choice: "project" | "team";
      file: "project.md" | "team.md";
      heading: LearningHeading;
      text: string;
    }
  | {
      candidateId: string;
      choice: "project" | "team";
      file: "project.md" | "team.md";
      skipped: "org";
    };

const diaryHeadingSet = new Set<string>(diaryEntryHeadings);

/** Scope frontmatter `learnings: on|off`. */
export function scopeRunsLearnings(scopeBody: string): boolean {
  const value = scalar(frontmatterText(scopeBody), "learnings");
  if (value === "on") return true;
  if (value === "off") return false;
  throw new Error("Scope learnings must be on or off");
}

/** A fresh diary template has comments only, so it has no entry. */
export function diaryHasEntry(body: string): boolean {
  let heading = "";
  for (const line of body.split(/\r?\n/)) {
    const match = /^##(?!#)\s+(.+?)\s*$/.exec(line);
    if (match?.[1]) {
      heading = match[1];
      continue;
    }
    if (!diaryHeadingSet.has(heading)) continue;
    const trimmed = line.trim();
    if (trimmed.length === 0 || trimmed.startsWith("<!--")) continue;
    return true;
  }
  return false;
}

export function candidateIdFor(text: string): string {
  return `c${practiceHash(learningTextSchema.parse(text)).slice(0, 12)}`;
}

export function practiceMarker(intentId: string, stageId: string, text: string): string {
  return `cid:${intentId}:${stageId}:${practiceHash(learningTextSchema.parse(text))}`;
}

export function practiceLine(text: string, learnedOn: string, marker: string): string {
  const parsed = learningTextSchema.parse(text);
  const date = learnedOnSchema.parse(learnedOn);
  return `- ${parsed} (learned ${date}) <!-- ${marker} -->`;
}

/**
 * Append one practice line under its heading.
 * The same marker is already kept, so a second call leaves the file unchanged.
 */
export function appendPracticeLine(body: string, heading: LearningHeading, line: string, marker: string): string {
  const tag = `<!-- ${marker} -->`;
  if (body.includes(tag)) return body;
  const lines = body.split(/\r?\n/);
  const headingLine = `## ${heading}`;
  const start = lines.findIndex((item) => item.trim() === headingLine);
  if (start < 0) {
    const base = body.endsWith("\n") ? body.slice(0, -1) : body;
    return `${base}\n\n${headingLine}\n\n${line}\n`;
  }
  let end = lines.length;
  for (let index = start + 1; index < lines.length; index += 1) {
    if ((lines[index] ?? "").startsWith("## ")) {
      end = index;
      break;
    }
  }
  const next = [...lines.slice(0, end), line, ...lines.slice(end)];
  const joined = next.join("\n");
  return body.endsWith("\n") && !joined.endsWith("\n") ? `${joined}\n` : joined;
}

/** The same bullet under that heading in org.md. A date suffix does not make it a new rule. */
export function orgBullet(orgBody: string, heading: LearningHeading, text: string): string | undefined {
  const wanted = practiceText(text);
  for (const line of sectionLines(orgBody, `## ${heading}`)) {
    const bullet = /^\s*-\s+(\S.*)$/.exec(line);
    const raw = bullet?.[1]?.trim();
    if (!raw || raw.startsWith("<!--")) continue;
    if (practiceText(raw) === wanted) return raw;
  }
  return undefined;
}

/**
 * The person's answer, checked against the corrections that were asked.
 * A line org.md already states under that heading is not written again.
 */
export function keepLearnings(
  candidates: readonly Pick<LearningCandidate, "candidateId" | "heading" | "text">[],
  selections: readonly LearningSelection[],
  orgBody: string,
): LearningKeep[] {
  if (candidates.length === 0) {
    throw new Error("Learning question has no correction");
  }
  const chosen = new Map<string, LearningSelection>();
  for (const selection of selections) {
    if (chosen.has(selection.candidateId)) {
      throw new Error(`Learning answer repeats ${selection.candidateId}`);
    }
    chosen.set(selection.candidateId, selection);
  }
  const known = new Set(candidates.map((candidate) => candidate.candidateId));
  for (const candidateId of chosen.keys()) {
    if (!known.has(candidateId)) {
      throw new Error(`Learning answer names unknown ${candidateId}`);
    }
  }
  return candidates.map((candidate) => {
    const selection = chosen.get(candidate.candidateId);
    if (!selection) {
      throw new Error(`Learning answer omits ${candidate.candidateId}`);
    }
    if (selection.choice === "no") {
      return { candidateId: candidate.candidateId, choice: "no" };
    }
    const file = selection.choice === "team" ? "team.md" : "project.md";
    const sentence = orgBullet(orgBody, candidate.heading, candidate.text);
    if (sentence) {
      return { candidateId: candidate.candidateId, choice: selection.choice, file, skipped: "org" };
    }
    return {
      candidateId: candidate.candidateId,
      choice: selection.choice,
      file,
      heading: candidate.heading,
      text: candidate.text,
    };
  });
}

export function learningGateId(stageId: string): string {
  return `learning:${stageIdSchema.parse(stageId)}`;
}

export function learningEventName(stageId: string): string {
  return `learning-answered:${stageIdSchema.parse(stageId)}`;
}

function practiceHash(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function practiceText(value: string): string {
  return value.trim().replace(/\s+\((?:learned|affirmed) \d{4}-\d{2}-\d{2}\)$/, "");
}

function sectionLines(body: string, headingLine: string): string[] {
  const lines = body.split(/\r?\n/);
  const start = lines.findIndex((item) => item.trim() === headingLine);
  if (start < 0) return [];
  const section: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.startsWith("## ")) break;
    section.push(line);
  }
  return section;
}

function frontmatterText(body: string): string {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(body);
  const text = match?.[1];
  if (text === undefined) {
    throw new Error("Missing frontmatter");
  }
  return text;
}

function scalar(text: string, key: string): string | undefined {
  for (const line of text.split(/\r?\n/)) {
    const field = new RegExp(`^${key}:\\s*(.*)$`).exec(line);
    if (!field) continue;
    const value = (field[1] ?? "").trim();
    return value.length > 0 ? value : undefined;
  }
  return undefined;
}
