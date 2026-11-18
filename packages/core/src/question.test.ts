import assert from "node:assert/strict";
import test from "node:test";
import { upstreamEvent } from "./audit.js";
import { gateAnswerSchema } from "./event.js";
import { pauseSpec, resumeTarget } from "./pause.js";
import {
  MAX_QUESTION_ROUNDS,
  answersPrompt,
  askQuestionsSchema,
  parseQuestionsFile,
  questionAnswerSchema,
  questionAnswerText,
  questionsFile,
} from "./question.js";
import { parseStageStream, stageCommand } from "./stage-cli.js";
import { assembleStagePrompt } from "./stage-prompt.js";

const questions = [
  { questionId: "Q1", text: "Which separator?", choices: ["Hyphen", "Underscore"], recommended: "Hyphen", answer: null },
  { questionId: "Q2", text: "Keep leading digits?", choices: [], recommended: "Yes", answer: null },
];

test("a question gate is per stage and round, keeps revisions apart, and is answered as QUESTION_ANSWERED", () => {
  assert.deepEqual(pauseSpec("question", "requirements-analysis", 0, 2), {
    gateId: "question:requirements-analysis@2",
    eventName: "question-answered:requirements-analysis@2",
    kind: "question",
  });
  assert.deepEqual(resumeTarget("question:requirements-analysis@2"), pauseSpec("question", "requirements-analysis", 0, 2));
  assert.deepEqual(resumeTarget("question:code-generation@1#r1"), pauseSpec("question", "code-generation", 1, 1));
  assert.equal(pauseSpec("question", "code-generation", 1, 1).gateId, "question:code-generation@1#r1");
  assert.throws(() => resumeTarget("question:code-generation"), /not a pause/);
  assert.equal(upstreamEvent("pause-answered", { gateId: "question:x@1" })?.name, "QUESTION_ANSWERED");
  assert.equal(upstreamEvent("pause-opened", { kind: "question" })?.name, "QUESTION_ASKED");
});

test("Edit file mode writes upstream's [Answer]: tags and reads them back, letters naming a choice", () => {
  const file = questionsFile(questions);
  assert.match(file, /## Q1\n\nWhich separator\?\n\nA\) Hyphen\nB\) Underscore\n\nRecommended: Hyphen\n\n\[Answer\]: \n/);
  const edited = file.replace("[Answer]: \n\n## Q2", "[Answer]: b\n\n## Q2").replace(/\[Answer\]: \n$/, "[Answer]: No,\nstrip them.\n");
  assert.deepEqual(parseQuestionsFile(edited, questions), [
    { questionId: "Q1", answer: "Underscore" },
    { questionId: "Q2", answer: "No,\nstrip them." },
  ]);
});

test("answers resume the conversation; a blank answer takes the recommendation; the last round says so", () => {
  const guided = questionAnswerSchema.parse({ mode: "guide", answers: [{ questionId: "Q1", answer: "Hyphen" }, { questionId: "Q2", answer: "" }] });
  const prompt = answersPrompt(questions, guided, 1);
  assert.match(prompt, /Q1: Which separator\?\nAnswer: Hyphen/);
  assert.match(prompt, /Q2: Keep leading digits\?\nAnswer: \(none given; use your recommendation: Yes/);
  assert.match(prompt, /Ask again with ask_question only if/);
  assert.match(answersPrompt(questions, guided, MAX_QUESTION_ROUNDS), /last round of questions\. Do not ask again/);
  const chat = questionAnswerSchema.parse({ mode: "chat", message: "Hyphens, and keep digits." });
  assert.match(answersPrompt(questions, chat, 1), /replied in their own words:\n\nHyphens, and keep digits\./);
  assert.equal(questionAnswerText(guided), "Q1: Hyphen\nQ2: (recommended)");
  assert.throws(() => questionAnswerSchema.parse({ mode: "chat" }), /Write a reply/);
  assert.throws(() => questionAnswerSchema.parse({ mode: "guide", answers: [{ questionId: "Q1", answer: "" }] }), /at least one/);
  assert.equal(gateAnswerSchema.parse({ text: "x", questions: chat }).questions?.mode, "chat");
  assert.throws(() => askQuestionsSchema.parse({ questions: [] }));
});

test("Claude Code keeps its conversation in the workspace and can resume it; other CLIs cannot", () => {
  const id = "4053f9a9-6dc4-4e3c-a930-8d7a57582c29";
  assert.match(stageCommand("claude"), /CLAUDE_CONFIG_DIR=\/workspace\/\.caidlc\/claude/);
  assert.doesNotMatch(stageCommand("claude"), /--resume/);
  assert.match(stageCommand("claude", id), new RegExp(`--resume ${id}`));
  assert.throws(() => stageCommand("claude", "x; rm -rf /"), /cannot resume/);
  assert.throws(() => stageCommand("codex", id), /cannot resume/);
  const stream = JSON.stringify({ type: "result", subtype: "success", result: "Waiting for answers.", session_id: id, usage: {} });
  assert.equal(parseStageStream("claude", stream).sessionId, id);
});

test("the stage prompt tells a resumable stage to ask through ask_question, others not to ask, and carries earlier answers", () => {
  const base = {
    stageId: "requirements-analysis",
    scopeId: "bugfix",
    intentText: "Fix slugify",
    stageBody: "---\nslug: requirements-analysis\n---\n# Requirements",
    leadAgent: null,
    supportAgents: [],
    rules: [],
  };
  assert.match(assembleStagePrompt({ ...base, questions: true }), /call the ask_question tool/);
  assert.match(assembleStagePrompt(base), /Do not ask the person questions in your reply/);
  const later = assembleStagePrompt({
    ...base,
    questions: true,
    answered: [{ stageId: "workspace-scaffold", text: "Which separator?", answer: "Hyphen" }],
  });
  assert.match(later, /## Questions already answered in this run[\s\S]*- \(workspace-scaffold\) Which separator\?\n {2}Answer: Hyphen/);
  assert.doesNotMatch(assembleStagePrompt(base), /already answered/);
});
