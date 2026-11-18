import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";

/**
 * Compose with AI: reads what a person typed into a draft and suggests the scope that fits, with a clearer
 * statement of the intent. It runs in the worker, which holds the model credential; the browser and the
 * stage sandbox never see it. The person keeps or discards the suggestion.
 */

export type ScopeChoice = { id: string; description: string; depth: string };

export type ComposeSuggestion = { scopeId: string; why: string; text: string };

const suggestionSchema = z.object({
  scopeId: z.string().describe("The id of the scope that fits best, exactly as listed"),
  why: z.string().describe("One or two sentences on why this scope fits"),
  text: z.string().describe("The intent restated: what to change, where, and how to know it is done"),
});

export class ComposeError extends Error {}

export async function suggestCompose(
  client: Pick<Anthropic, "messages">,
  model: string,
  input: { text: string; scopes: readonly ScopeChoice[] },
): Promise<ComposeSuggestion> {
  const scopes = input.scopes.map((scope) => `- ${scope.id} (depth ${scope.depth}): ${scope.description}`).join("\n");
  const response = await client.messages.parse({
    model,
    max_tokens: 4000,
    system:
      "You help a software team start an AI-DLC intent. Pick the one scope that fits the person's intent from the list, and restate the intent so the agents that run it know what to change, where, and how to tell it is done. Keep every fact the person gave; do not invent requirements, files, or numbers. Keep it short: a few sentences or a short list.",
    messages: [
      {
        role: "user",
        content: `Scopes:\n${scopes}\n\nThe person's intent:\n${input.text}`,
      },
    ],
    output_config: { format: zodOutputFormat(suggestionSchema) },
  });
  if (response.stop_reason === "refusal") {
    throw new ComposeError("The model declined to suggest a scope for this intent.");
  }
  const parsed = response.parsed_output;
  if (!parsed) throw new ComposeError("The model's suggestion could not be read.");
  if (!input.scopes.some((scope) => scope.id === parsed.scopeId)) {
    throw new ComposeError(`The model suggested a scope that is not listed: ${parsed.scopeId}`);
  }
  return { scopeId: parsed.scopeId, why: parsed.why.trim(), text: parsed.text.trim() };
}
