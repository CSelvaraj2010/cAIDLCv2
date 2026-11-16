import type { Event, EventType } from "./event.js";

export interface Session {
  create(): Promise<string>;
  emitEvent(sessionId: string, type: EventType, payload: unknown): Promise<Event>;
  getEvents(sessionId: string, afterSeq?: number): Promise<Event[]>;
}
