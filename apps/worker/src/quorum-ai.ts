import type Anthropic from "@anthropic-ai/sdk";

/**
 * Quorum (slice 47, as the sample's `@quorum` asks): a member starts a discussion message with `@quorum` and the
 * space's model answers in the thread, from the intent, its work products and the thread so far. It runs in the
 * worker, which holds the model credential. Quorum only answers: it never answers a gate, resumes a run, or
 * changes a work product.
 */

export type QuorumContext = {
  intent: string;
  /** What the thread is about, as the Discussion tab names it. */
  about: string;
  /** The work product the thread is on, when it is on one, in full (as far as the budget allows). */
  anchored?: { title: string; body: string } | null;
  /** The run's current work products, trimmed. */
  artifacts: { title: string; body: string }[];
  /** The thread so far, oldest first; the last message is the ask. */
  transcript: { author: string; body: string }[];
};

export class QuorumError extends Error {}

/** Characters of context sent with an ask, all told. */
export const QUORUM_CONTEXT_CHARS = 120_000;

const SYSTEM = [
  "You are Quorum, the assistant in an AI-DLC team's discussion thread. A member asked you a question by starting a message with @quorum.",
  "Answer from the intent, the work products and the thread you are given. Say plainly when they do not settle the question, and what would.",
  "You only answer. You cannot approve or reject a gate, answer an agent's question, resume the run, or change a work product; if asked to, say a member does that in the run.",
  "Be brief and concrete: a few sentences or a short list in Markdown. Name the work product or requirement you rely on. Do not invent requirements, files or numbers.",
].join(" ");

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n…(trimmed)`;
}

/** The ask's prompt: the context, budgeted, then the thread. */
export function quorumPrompt(context: QuorumContext): string {
  let budget = QUORUM_CONTEXT_CHARS;
  const take = (text: string, max: number) => {
    const clipped = clip(text, Math.max(0, Math.min(max, budget)));
    budget -= clipped.length;
    return clipped;
  };
  const parts: string[] = [];
  parts.push(`<intent>\n${take(context.intent, 20_000)}\n</intent>`);
  parts.push(`The thread is about ${context.about}.`);
  const thread = context.transcript.map((message) => `${message.author}: ${message.body}`).join("\n\n");
  const threadText = take(thread, 30_000);
  if (context.anchored) parts.push(`<work-product title="${context.anchored.title.replace(/"/g, "'")}">\n${take(context.anchored.body, 40_000)}\n</work-product>`);
  for (const artifact of context.artifacts) {
    if (budget <= 500) break;
    parts.push(`<work-product title="${artifact.title.replace(/"/g, "'")}">\n${take(artifact.body, 6_000)}\n</work-product>`);
  }
  parts.push(`<thread>\n${threadText}\n</thread>`);
  parts.push("Answer the last message in the thread.");
  return parts.join("\n\n");
}

export async function answerQuorum(client: Pick<Anthropic, "messages">, model: string, context: QuorumContext): Promise<string> {
  if (context.transcript.length === 0) throw new QuorumError("There is no question to answer");
  const response = await client.messages.create({
    model,
    max_tokens: 2000,
    system: SYSTEM,
    messages: [{ role: "user", content: quorumPrompt(context) }],
  });
  if (response.stop_reason === "refusal") throw new QuorumError("Quorum declined to answer this ask.");
  const text = response.content
    .map((block) => (block.type === "text" ? block.text : ""))
    .join("")
    .trim();
  if (!text) throw new QuorumError("Quorum's answer was empty.");
  return text.slice(0, 7900);
}
