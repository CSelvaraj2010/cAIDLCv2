/**
 * `start <text> [scope]`, or `start --scope <scope> <text>`. A flag is never taken as the intent: a run
 * once started with the text "--scope" because the flag was not understood.
 */
export function startArgs(args: readonly string[]): { text: string; scopeId?: string } {
  const rest = [...args];
  let scopeId: string | undefined;
  const flag = rest.indexOf("--scope");
  if (flag >= 0) {
    scopeId = rest[flag + 1];
    if (!scopeId || scopeId.startsWith("-")) throw new Error("--scope needs a scope id, such as bugfix");
    rest.splice(flag, 2);
  }
  const text = rest[0];
  if (!text) throw new Error("start requires the intent text");
  if (text.startsWith("--")) throw new Error(`Unknown option ${text}. Use: start <text> [scope], or start --scope <scope> <text>`);
  return { text, scopeId: scopeId ?? rest[1] };
}
