import { z } from "zod";

export const eventTypes = ["user", "assistant", "tool_call", "tool_result", "artifact", "plan"] as const;

export const eventTypeSchema = z.enum(eventTypes);

export type EventType = z.infer<typeof eventTypeSchema>;

export const eventSchema = z.object({
  sessionId: z.string().uuid(),
  seq: z.number().int().positive(),
  at: z.string().datetime(),
  type: eventTypeSchema,
  payload: z.unknown(),
});

export type Event = z.infer<typeof eventSchema>;

export const intentInputSchema = z.object({
  sessionId: z.string().uuid(),
  text: z.string().min(1),
  scopeId: z.string().min(1).default("bugfix"),
  spaceId: z.string().uuid(),
});

export type IntentInput = z.infer<typeof intentInputSchema>;

export const gateAnswerSchema = z.object({
  text: z.string().min(1),
});

export type GateAnswer = z.infer<typeof gateAnswerSchema>;

export const toolCallPayloadSchema = z.object({
  name: z.string().min(1),
  sandboxId: z.string().min(1),
  command: z.string().min(1),
});

export type ToolCallPayload = z.infer<typeof toolCallPayloadSchema>;

export const toolResultPayloadSchema = z.object({
  name: z.string().min(1),
  sandboxId: z.string().min(1),
  output: z.string(),
});

export type ToolResultPayload = z.infer<typeof toolResultPayloadSchema>;
