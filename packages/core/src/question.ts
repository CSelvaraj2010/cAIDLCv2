import { z } from "zod";

/**
 * Questions a stage asks the person while it runs (upstream stage-protocol §3 question flow).
 * The agent records its questions with ask_question and ends its turn. The engine parks the stage,
 * and the person answers in one of three modes: Guide me (one question at a time, with choices),
 * Edit file (every question in one document with [Answer]: lines), or Chat (a free reply).
 * The engine then resumes the same CLI conversation with the answers.
 */

/** A stage may ask this many rounds of questions; after that it must decide and record its defaults. */
export const MAX_QUESTION_ROUNDS = 3;

export const questionModes = ["guide", "file", "chat"] as const;
export type QuestionMode = (typeof questionModes)[number];

export const askedQuestionSchema = z.object({
  text: z.string().trim().min(1).max(2000),
  choices: z.array(z.string().trim().min(1).max(300)).max(8).default([]),
  /** The agent's own answer if the person has no preference. */
  recommended: z.string().trim().max(1000).optional(),
  /** Why the agent needs this answer. */
  why: z.string().trim().max(1000).optional(),
});

export type AskedQuestion = z.infer<typeof askedQuestionSchema>;

export const askQuestionsSchema = z.object({
  questions: z.array(askedQuestionSchema).min(1).max(10),
});

export const stageQuestionSchema = z.object({
  executionId: z.string().min(1),
  stageInstanceId: z.string().min(1),
  /** The stage revision the question was asked in. */
  revision: z.number().int().nonnegative(),
  /** 1 for the stage's first round of questions. */
  round: z.number().int().positive(),
  /** Q1, Q2, ... within the round. */
  questionId: z.string().regex(/^Q[1-9][0-9]*$/),
  text: z.string().min(1),
  choices: z.array(z.string()),
  recommended: z.string().nullable(),
  why: z.string().nullable(),
  answer: z.string().nullable(),
});

export type StageQuestion = z.infer<typeof stageQuestionSchema>;

export const questionAnswerSchema = z
  .object({
    mode: z.enum(questionModes),
    /** Guide me and Edit file: one answer per question id. */
    answers: z.array(z.object({ questionId: z.string().regex(/^Q[1-9][0-9]*$/), answer: z.string().trim().max(4000) })).default([]),
    /** Chat: the person's reply, in their words. */
    message: z.string().trim().max(8000).optional(),
  })
  .superRefine((value, context) => {
    if (value.mode === "chat" && !value.message) {
      context.addIssue({ code: "custom", path: ["message"], message: "Write a reply." });
    }
    if (value.mode !== "chat" && value.answers.every((item) => item.answer.length === 0)) {
      context.addIssue({ code: "custom", path: ["answers"], message: "Answer at least one question." });
    }
  });

export type QuestionAnswer = z.infer<typeof questionAnswerSchema>;

/** Numbered questions for one round. */
export function numberQuestions(asked: readonly AskedQuestion[]): (AskedQuestion & { questionId: string })[] {
  return asked.map((question, index) => ({ ...question, questionId: `Q${index + 1}` }));
}

/** Edit file mode: the questions as one document, upstream's [Answer]: tags left for the person. */
export function questionsFile(questions: readonly Pick<StageQuestion, "questionId" | "text" | "choices" | "recommended" | "answer">[]): string {
  const blocks = questions.map((question) => {
    const lines = [`## ${question.questionId}`, "", question.text];
    if (question.choices.length > 0) {
      lines.push("", ...question.choices.map((choice, index) => `${String.fromCharCode(65 + index)}) ${choice}`));
    }
    if (question.recommended) lines.push("", `Recommended: ${question.recommended}`);
    lines.push("", `[Answer]: ${question.answer ?? ""}`);
    return lines.join("\n");
  });
  return blocks.join("\n\n") + "\n";
}

/**
 * Reads the [Answer]: lines back out of an edited questions file. A letter that names a choice
 * becomes that choice's text; an answer may continue on the lines below its tag.
 */
export function parseQuestionsFile(
  body: string,
  questions: readonly Pick<StageQuestion, "questionId" | "choices">[],
): { questionId: string; answer: string }[] {
  const answers: { questionId: string; answer: string }[] = [];
  const sections = body.split(/^##\s+/m).slice(1);
  for (const section of sections) {
    const questionId = /^(Q[1-9][0-9]*)\b/.exec(section)?.[1];
    const question = questions.find((item) => item.questionId === questionId);
    if (!questionId || !question) continue;
    const tag = /^\[Answer\]:[ \t]*(.*)$/m.exec(section);
    if (!tag) continue;
    const rest = section.slice((tag.index ?? 0) + tag[0].length);
    const answer = `${tag[1] ?? ""}${rest}`.trim();
    answers.push({ questionId, answer: choiceText(answer, question.choices) });
  }
  return answers;
}

function choiceText(answer: string, choices: readonly string[]): string {
  const letter = /^([A-H])\)?$/i.exec(answer.trim())?.[1];
  if (!letter) return answer;
  return choices[letter.toUpperCase().charCodeAt(0) - 65] ?? answer;
}

/** The message that resumes the agent's conversation with the person's answers. */
export function answersPrompt(
  questions: readonly Pick<StageQuestion, "questionId" | "text" | "recommended">[],
  answer: QuestionAnswer,
  round: number,
): string {
  const lines = ["The person answered your questions. Continue the stage from where you stopped.", ""];
  if (answer.mode === "chat") {
    lines.push("They replied in their own words:", "", answer.message ?? "", "");
    lines.push("Your questions were:", ...questions.map((question) => `- ${question.questionId}: ${question.text}`));
  } else {
    for (const question of questions) {
      const given = answer.answers.find((item) => item.questionId === question.questionId)?.answer ?? "";
      lines.push(`${question.questionId}: ${question.text}`);
      lines.push(
        given
          ? `Answer: ${given}`
          : `Answer: (none given; use your recommendation${question.recommended ? `: ${question.recommended}` : ""} and record it as an assumption)`,
      );
      lines.push("");
    }
  }
  lines.push(
    round >= MAX_QUESTION_ROUNDS
      ? "This was the last round of questions. Do not ask again: decide anything still open, record the assumption in the artifact, and finish the stage."
      : "Ask again with ask_question only if something is still blocking; otherwise finish the stage.",
  );
  return lines.join("\n");
}

/** The answer text kept on the gate row. */
export function questionAnswerText(answer: QuestionAnswer): string {
  if (answer.mode === "chat") return answer.message ?? "";
  return answer.answers.map((item) => `${item.questionId}: ${item.answer || "(recommended)"}`).join("\n");
}
