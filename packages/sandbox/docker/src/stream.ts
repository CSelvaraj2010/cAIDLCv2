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
