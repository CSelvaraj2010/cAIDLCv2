import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { SandboxManager } from "@anthropic-ai/sandbox-runtime";
import { sandboxRelativePath, type Sandbox, type SandboxPolicy, type SandboxResources } from "@caidlc/core";
import { toSandboxRuntimeConfig } from "./policy.js";

export class SrtSandbox implements Sandbox {
  private activeId: string | undefined;
  private workspace: string | undefined;

  async provision(resources: SandboxResources, policy: SandboxPolicy): Promise<{ id: string }> {
    if (resources.image !== "host") {
      throw new Error("srt sandbox runs on the host. Pass image \"host\".");
    }
    if (this.activeId) {
      throw new Error("srt sandbox already provisioned in this process");
    }
    await SandboxManager.initialize(toSandboxRuntimeConfig(policy));
    const root = path.join(os.tmpdir(), "caidlc-sandboxes");
    await mkdir(root, { recursive: true });
    this.workspace = await mkdtemp(path.join(root, "srt-"));
    this.activeId = randomUUID();
    return { id: this.activeId };
  }

  async writeFile(id: string, filePath: string, body: string): Promise<void> {
    if (this.activeId !== id || !this.workspace) {
      throw new Error(`Unknown srt sandbox ${id}`);
    }
    const relative = sandboxRelativePath(filePath);
    const root = path.resolve(this.workspace);
    const full = path.resolve(root, relative);
    const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
    if (full !== root && !full.startsWith(prefix)) {
      throw new Error(`Sandbox path must stay inside the workspace: ${filePath}`);
    }
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, body, "utf8");
  }

  async execute(
    id: string,
    command: string,
    env?: Readonly<Record<string, string>>,
  ): Promise<string> {
    if (this.activeId !== id) {
      throw new Error(`Unknown srt sandbox ${id}`);
    }
    const wrapped = await SandboxManager.wrapWithSandbox(command);
    return runWrapped(wrapped, env);
  }

  async hostWorkspace(id: string): Promise<string> {
    if (this.activeId !== id || !this.workspace) {
      throw new Error(`Unknown srt sandbox ${id}`);
    }
    return this.workspace;
  }

  async destroy(id: string): Promise<void> {
    if (this.activeId !== id) {
      throw new Error(`Unknown srt sandbox ${id}`);
    }
    const workspace = this.workspace;
    this.activeId = undefined;
    this.workspace = undefined;
    await SandboxManager.reset();
    if (workspace) {
      await rm(workspace, { recursive: true, force: true });
    }
  }
}

function runWrapped(command: string, env?: Readonly<Record<string, string>>): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      shell: true,
      windowsHide: true,
      env: env ? { ...process.env, ...env } : process.env,
    });
    let output = "";
    child.stdout?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve(output);
        return;
      }
      reject(new Error(output || `sandboxed command exited ${code ?? "unknown"}`));
    });
  });
}
