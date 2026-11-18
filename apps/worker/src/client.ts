import type { RunView } from "./operations.js";

/** The control API from the CLI's side. */
export class ControlClient {
  private readonly base: URL;

  constructor(
    baseUrl: string,
    private readonly token: string,
  ) {
    this.base = new URL(baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`);
  }

  start(text: string, scopeId?: string): Promise<{ sessionId: string; runId: string }> {
    return this.call("POST", "intents", { text, ...(scopeId ? { scopeId } : {}) });
  }

  bindRepository(url: string, baseBranch?: string, name?: string): Promise<unknown> {
    return this.call("PUT", "repository", { url, ...(baseBranch ? { baseBranch } : {}), ...(name ? { name } : {}) });
  }

  describe(runId: string): Promise<RunView> {
    return this.call("GET", `intents/${encodeURIComponent(runId)}`);
  }

  /** Free text approves; a decision object can request changes, accept as-is, or skip ahead. */
  async answer(
    runId: string,
    answer:
      | string
      | { decision: string; feedback?: string; skipTo?: string }
      | { questions: { mode: "guide" | "file" | "chat"; answers?: { questionId: string; answer: string }[]; message?: string } },
  ): Promise<void> {
    await this.call("POST", `intents/${encodeURIComponent(runId)}/answer`, typeof answer === "string" ? { text: answer } : answer);
  }

  async learn(runId: string, stageId: string, selections: unknown): Promise<void> {
    await this.call("POST", `intents/${encodeURIComponent(runId)}/learn`, { stageId, selections });
  }

  async cancel(runId: string): Promise<void> {
    await this.call("POST", `intents/${encodeURIComponent(runId)}/cancel`);
  }

  /** Polls until the run reaches one of the target engine statuses. */
  async waitFor(runId: string, targets: RunView["status"][], timeoutMs: number): Promise<RunView> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const view = await this.describe(runId);
      if (targets.includes(view.status)) {
        return view;
      }
      if (Date.now() > deadline) {
        throw new Error(`Run ${runId} stayed ${view.status}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  private async call<T>(method: "GET" | "POST" | "PUT", path: string, body?: unknown): Promise<T> {
    const response = await fetch(new URL(path, this.base), {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(method !== "GET" ? { "content-type": "application/json" } : {}),
      },
      ...(method !== "GET" ? { body: JSON.stringify(body ?? {}) } : {}),
    });
    const text = await response.text();
    let parsed: unknown;
    try {
      parsed = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      throw new Error(`Worker returned ${response.status} with a body that is not JSON`);
    }
    if (!response.ok) {
      const message =
        parsed !== null && typeof parsed === "object" && "error" in parsed && typeof parsed.error === "string"
          ? parsed.error
          : `HTTP ${response.status}`;
      throw new Error(message);
    }
    return parsed as T;
  }
}
