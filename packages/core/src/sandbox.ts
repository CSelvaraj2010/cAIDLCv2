import { z } from "zod";

export const sandboxPolicySchema = z.object({
  allowWrite: z.array(z.string()),
  denyRead: z.array(z.string()),
  allowedDomains: z.array(z.string()),
});

export type SandboxPolicy = z.infer<typeof sandboxPolicySchema>;

export const sandboxResourcesSchema = z.object({
  image: z.string().min(1),
});

export type SandboxResources = z.infer<typeof sandboxResourcesSchema>;

/** A workspace-relative path. Absolute paths and `..` segments are refused. */
export function sandboxRelativePath(input: string): string {
  const segments = input.split(/[\\/]/);
  if (
    input.length === 0 ||
    input.startsWith("/") ||
    input.startsWith("\\") ||
    /^[A-Za-z]:/.test(input) ||
    segments.includes("..") ||
    segments.includes("")
  ) {
    throw new Error(`Sandbox path must stay inside the workspace: ${input}`);
  }
  return segments.join("/");
}

export interface Sandbox {
  provision(resources: SandboxResources, policy: SandboxPolicy): Promise<{ id: string }>;
  /** Write one file under the sandbox workspace. The path is relative. */
  writeFile(id: string, path: string, body: string): Promise<void>;
  /**
   * Run a command. env exists only for this command.
   * Callers must not put those values in the returned output.
   */
  execute(
    id: string,
    command: string,
    env?: Readonly<Record<string, string>>,
    /** Called with each complete stdout line as it arrives. The full stdout is still returned. */
    onLine?: (line: string) => void,
  ): Promise<string>;
  destroy(id: string): Promise<void>;
  /** The workspace's path on the worker host, where host-side git prepares and commits the checkout. */
  hostWorkspace(id: string): Promise<string>;
}
