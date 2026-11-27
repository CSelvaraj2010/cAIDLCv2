/** Splits a byte stream into complete lines. A trailing partial line waits for more input or for flush. */
export class LineSplitter {
  private pending = "";

  constructor(private readonly onLine: (line: string) => void) {}

  push(chunk: string): void {
    this.pending += chunk;
    let newline = this.pending.indexOf("\n");
    while (newline >= 0) {
      const line = this.pending.slice(0, newline).replace(/\r$/, "");
      this.pending = this.pending.slice(newline + 1);
      if (line.length > 0) this.onLine(line);
      newline = this.pending.indexOf("\n");
    }
  }

  flush(): void {
    const line = this.pending.replace(/\r$/, "");
    this.pending = "";
    if (line.length > 0) this.onLine(line);
  }
}

/**
 * Removes every secret value from text that may leave the sandbox in an error.
 * Values shorter than 8 characters are not treated as secrets, so a short model id is left alone.
 */
export function redact(text: string, secrets: readonly string[]): string {
  let safe = text;
  for (const secret of secrets) {
    if (secret.length >= 8) safe = safe.split(secret).join("[redacted]");
  }
  return safe.replace(/sk-ant-[A-Za-z0-9_-]+/g, "[redacted]").replace(/sk-[A-Za-z0-9_-]{20,}/g, "[redacted]");
}

/** The last lines of stderr, bounded, for an error message. */
export function stderrTail(stderr: string, maxLines = 12, maxChars = 2000): string {
  const lines = stderr.split(/\r?\n/).filter((line) => line.trim().length > 0);
  const tail = lines.slice(-maxLines).join("\n");
  return tail.length > maxChars ? tail.slice(tail.length - maxChars) : tail;
}

/**
 * The CLI's own error from its JSON event stream, for a stage command that exited non-zero: Claude Code's
 * `result` event with `is_error` (for example "Invalid API key"), or an `error` event as Codex and OpenCode emit.
 * Empty when the stream says nothing, so the caller falls back to stderr. Verification S4 found the gate card
 * showing only the exit code while the reason sat in stdout.
 */
export function stdoutError(stdout: string, maxChars = 500): string {
  const lines = stdout.split(/\r?\n/);
  for (let index = lines.length - 1; index >= 0 && index >= lines.length - 200; index--) {
    const line = lines[index]?.trim() ?? "";
    if (!line.startsWith("{")) continue;
    let event: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) continue;
      event = parsed as Record<string, unknown>;
    } catch {
      continue;
    }
    const text = errorText(event) ?? errorText(event.msg);
    if (text) return text.length > maxChars ? `${text.slice(0, maxChars)}…` : text;
  }
  return "";
}

function errorText(value: unknown): string | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const event = value as Record<string, unknown>;
  if (event.type === "result" && event.is_error === true && typeof event.result === "string" && event.result.trim()) {
    return event.result.trim();
  }
  if (event.type !== "error") return null;
  if (typeof event.message === "string" && event.message.trim()) return event.message.trim();
  const inner = event.error;
  if (typeof inner === "string" && inner.trim()) return inner.trim();
  if (inner !== null && typeof inner === "object") {
    const nested = inner as Record<string, unknown>;
    const data = nested.data !== null && typeof nested.data === "object" ? (nested.data as Record<string, unknown>) : {};
    const message = typeof nested.message === "string" ? nested.message : typeof data.message === "string" ? data.message : "";
    if (message.trim()) return message.trim();
  }
  return null;
}
