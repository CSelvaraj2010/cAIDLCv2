import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { sandboxRelativePath, type Sandbox, type SandboxPolicy, type SandboxResources } from "@caidlc/core";
import { LineSplitter, redact, stderrTail, stdoutError } from "./stream.js";

const execFileAsync = promisify(execFile);

const idPattern = /^caidlc-[0-9a-f-]{36}$/;
const envNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/;
const domainPattern =
  /^(?=.{1,253}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const workspaceRoot = path.join(os.tmpdir(), "caidlc-sandboxes");
const imageDir = fileURLToPath(new URL("../image", import.meta.url));

export const stageImage = "caidlc-stage:local";

const stageNetwork = "caidlc-stages";
const proxyName = "caidlc-egress-proxy";
const proxyPort = 8080;

export class DockerSandbox implements Sandbox {
  private egressDomains: readonly string[] = [];
  private proxyUrl: string | undefined;

  async openEgress(domains: readonly string[]): Promise<void> {
    const allowed = domains.map(assertDomain);
    if (allowed.length === 0) {
      throw new Error("Egress requires at least one domain");
    }
    await this.closeEgress();
    await docker(["build", "-t", stageImage, imageDir], 64 * 1024 * 1024);
    try {
      await docker(["network", "create", "--internal", stageNetwork]);
    } catch (error) {
      if (!missingOrExists(error, "already exists")) {
        throw error;
      }
    }
    await docker([
      "run",
      "-d",
      "--name",
      proxyName,
      "--network",
      "bridge",
      "-e",
      `CAIDLC_ALLOWED_DOMAINS=${allowed.join(",")}`,
      "--entrypoint",
      "node",
      stageImage,
      "/opt/stage/egress-proxy.mjs",
    ]);
    // Bridge is attached first so the proxy keeps a default route. Stage
    // containers join only the internal network and can reach this proxy.
    await docker(["network", "connect", stageNetwork, proxyName]);
    const inspected = await docker([
      "inspect",
      "-f",
      `{{(index .NetworkSettings.Networks "${stageNetwork}").IPAddress}}`,
      proxyName,
    ]);
    const ip = inspected.stdout.trim();
    if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
      throw new Error("Egress proxy has no address on the stage network");
    }
    await waitForProxy();
    this.proxyUrl = `http://${ip}:${proxyPort}`;
    this.egressDomains = allowed;
  }

  async closeEgress(): Promise<void> {
    this.proxyUrl = undefined;
    this.egressDomains = [];
    await reapStageContainers();
    await reapForwarders();
    await removeIfPresent(["rm", "-f", proxyName], "No such container");
    await removeIfPresent(["network", "rm", stageNetwork], "not found");
    await rm(workspaceRoot, { recursive: true, force: true });
  }

  /**
   * Publish one host port onto the stage network. The forwarder joins the
   * bridge first so it can dial the host, then the internal network so a
   * stage container can dial it. The database stays on the host.
   */
  async openStageForward(port: number): Promise<{ url: string; close: () => Promise<void> }> {
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new Error("Refusing stage forward port");
    }
    const name = `caidlc-fwd-${randomUUID()}`;
    const remove = () => removeIfPresent(["rm", "-f", name], "No such container");
    try {
      await docker([
        "run",
        "-d",
        "--name",
        name,
        "--network",
        "bridge",
        "--add-host",
        "host.docker.internal:host-gateway",
        "--label",
        "caidlc.forward=mcp",
        "-e",
        `CAIDLC_FORWARD_TARGET=host.docker.internal:${port}`,
        "-e",
        `CAIDLC_FORWARD_PORT=${port}`,
        "--entrypoint",
        "node",
        stageImage,
        "/opt/stage/tcp-forward.mjs",
      ]);
      await docker(["network", "connect", stageNetwork, name]);
      const inspected = await docker([
        "inspect",
        "-f",
        `{{(index .NetworkSettings.Networks "${stageNetwork}").IPAddress}}`,
        name,
      ]);
      const ip = inspected.stdout.trim();
      if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(ip)) {
        throw new Error("Stage forwarder has no address on the stage network");
      }
      await waitForForward(name, port);
      return {
        url: `http://${ip}:${port}/`,
        close: remove,
      };
    } catch (error) {
      await remove();
      throw error;
    }
  }

  async provision(resources: SandboxResources, policy: SandboxPolicy): Promise<{ id: string }> {
    const networked = policy.allowedDomains.length > 0;
    if (networked) {
      for (const domain of policy.allowedDomains) {
        assertDomain(domain);
        if (!this.egressDomains.includes(domain)) {
          throw new Error(`Sandbox domain ${domain} is outside the open egress allowlist`);
        }
      }
      if (!this.proxyUrl) {
        throw new Error("Sandbox egress is not open");
      }
    }
    await mkdir(workspaceRoot, { recursive: true });
    const workspace = await mkdtemp(path.join(workspaceRoot, "sb-"));
    const id = `caidlc-${randomUUID()}`;
    const args = [
      "run",
      "-d",
      "--name",
      id,
      "--network",
      networked ? stageNetwork : "none",
      "--label",
      `caidlc.workspace=${workspace}`,
      ...(networked ? ["--label", "caidlc.egress=proxy"] : []),
      "-v",
      `${workspace}:/workspace`,
      "-w",
      "/workspace",
      "--entrypoint",
      "sleep",
      resources.image,
      "infinity",
    ];
    try {
      await docker(args);
    } catch (error) {
      await docker(["rm", "-f", id]).catch(() => undefined);
      await rm(workspace, { recursive: true, force: true });
      throw error;
    }
    return { id };
  }

  async writeFile(id: string, filePath: string, body: string): Promise<void> {
    assertId(id);
    const relative = sandboxRelativePath(filePath);
    const workspace = await workspaceOf(id);
    const full = path.resolve(workspace, relative);
    if (!isInside(workspace, full)) {
      throw new Error(`Sandbox path must stay inside the workspace: ${filePath}`);
    }
    await mkdir(path.dirname(full), { recursive: true });
    await writeFile(full, body, "utf8");
  }

  async execute(
    id: string,
    command: string,
    env?: Readonly<Record<string, string>>,
    onLine?: (line: string) => void,
  ): Promise<string> {
    assertId(id);
    const args = ["exec"];
    const secrets: string[] = [];
    for (const [key, value] of Object.entries(env ?? {})) {
      if (!envNamePattern.test(key) || value.includes("\0") || value.includes("\n") || value.includes("\r")) {
        throw new Error(`Refusing environment variable ${key}`);
      }
      // The values reach docker through its environment, not its argv, so they stay out of process listings.
      args.push("-e", key);
      secrets.push(value);
    }
    if (await usesEgress(id)) {
      if (!this.proxyUrl) {
        throw new Error("Sandbox egress is not open");
      }
      args.push("-e", "NODE_NO_WARNINGS=1", "-e", `CAIDLC_HTTPS_PROXY=${this.proxyUrl}`);
    }
    args.push(id, "sh", "-c", command);
    return streamDocker(args, { ...(env ?? {}) }, secrets, onLine);
  }

  async hostWorkspace(id: string): Promise<string> {
    assertId(id);
    return workspaceOf(id);
  }

  async destroy(id: string): Promise<void> {
    assertId(id);
    const workspace = await workspaceOf(id).catch(() => undefined);
    await docker(["rm", "-f", id]);
    if (workspace) {
      await rm(workspace, { recursive: true, force: true });
    }
  }
}

function assertDomain(domain: string): string {
  if (!domainPattern.test(domain)) {
    throw new Error(`Refusing domain ${domain}`);
  }
  return domain;
}

async function usesEgress(id: string): Promise<boolean> {
  const inspected = await docker([
    "inspect",
    "-f",
    '{{index .Config.Labels "caidlc.egress"}}',
    id,
  ]);
  return inspected.stdout.trim() === "proxy";
}

async function waitForProxy(): Promise<void> {
  const probe = [
    "exec",
    proxyName,
    "node",
    "-e",
    "fetch('http://127.0.0.1:8080').then((response) => process.exit(response.status === 405 ? 0 : 1)).catch(() => process.exit(1))",
  ];
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await docker(probe);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error("Egress proxy did not start listening");
}

async function waitForForward(name: string, port: number): Promise<void> {
  const probe = [
    "exec",
    name,
    "node",
    "-e",
    `fetch('http://127.0.0.1:${port}/').then(() => process.exit(0)).catch(() => process.exit(1))`,
  ];
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      await docker(probe);
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error("Stage forwarder did not reach the host");
}

async function reapForwarders(): Promise<void> {
  const listed = await docker(["ps", "-aq", "--filter", "label=caidlc.forward"]).catch(() => undefined);
  const ids = listed?.stdout.split(/\s+/).map((item) => item.trim()).filter(Boolean) ?? [];
  if (ids.length > 0) {
    await docker(["rm", "-f", ...ids]);
  }
}

async function reapStageContainers(): Promise<void> {
  const listed = await docker(["ps", "-aq", "--filter", "label=caidlc.workspace"]).catch(() => undefined);
  const ids = listed?.stdout.split(/\s+/).map((item) => item.trim()).filter(Boolean) ?? [];
  if (ids.length > 0) {
    await docker(["rm", "-f", ...ids]);
  }
}

async function removeIfPresent(args: string[], absentText: string): Promise<void> {
  try {
    await docker(args);
  } catch (error) {
    if (!missingOrExists(error, absentText)) {
      throw error;
    }
  }
}

function missingOrExists(error: unknown, text: string): boolean {
  return error instanceof Error && error.message.includes(text);
}

async function workspaceOf(id: string): Promise<string> {
  const inspected = await docker([
    "inspect",
    "-f",
    '{{index .Config.Labels "caidlc.workspace"}}',
    id,
  ]);
  const workspace = inspected.stdout.trim();
  if (!isManagedWorkspace(workspace)) {
    throw new Error(`Sandbox ${id} has no workspace`);
  }
  return path.resolve(workspace);
}

function isManagedWorkspace(candidate: string): boolean {
  if (candidate.length === 0 || candidate === "<no value>") {
    return false;
  }
  return isInside(path.resolve(workspaceRoot), path.resolve(candidate));
}

function isInside(root: string, candidate: string): boolean {
  const prefix = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
  return candidate === root || candidate.startsWith(prefix);
}

function assertId(id: string): void {
  if (!idPattern.test(id)) {
    throw new Error(`Refusing docker command for sandbox id ${id}`);
  }
}

/**
 * Runs docker with extra environment, streaming stdout lines as they arrive.
 * A non-zero exit throws with the redacted tail of stderr. Stdout is capped at 64 MiB.
 */
function streamDocker(
  args: string[],
  extraEnv: Record<string, string>,
  secrets: readonly string[],
  onLine?: (line: string) => void,
): Promise<string> {
  const maxStdout = 64 * 1024 * 1024;
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn("docker", args, {
      env: { ...process.env, ...extraEnv },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: string[] = [];
    let stdoutBytes = 0;
    let stderr = "";
    let overflow = false;
    const splitter = new LineSplitter((line) => {
      try {
        onLine?.(line);
      } catch {
        // A failing listener must not stop the stage.
      }
    });
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdoutBytes += Buffer.byteLength(chunk);
      if (stdoutBytes > maxStdout) {
        if (!overflow) {
          overflow = true;
          child.kill();
        }
        return;
      }
      stdout.push(chunk);
      splitter.push(chunk);
    });
    child.stderr.on("data", (chunk: string) => {
      stderr = (stderr + chunk).slice(-64 * 1024);
    });
    child.on("error", (error) => rejectPromise(new Error(redact(error.message, secrets))));
    child.on("close", (code) => {
      splitter.flush();
      if (overflow) {
        rejectPromise(new Error("Stage output exceeded 64 MiB"));
        return;
      }
      if (code !== 0) {
        // The CLI's own reason (an invalid key, a quota) is in its JSON stream; stderr adds the rest.
        const reason = [stdoutError(stdout.join("")), stderrTail(stderr)].filter(Boolean).join("\n");
        const tail = redact(reason, secrets);
        rejectPromise(new Error(`Stage command exited ${String(code)}${tail ? `: ${tail}` : ""}`));
        return;
      }
      resolvePromise(stdout.join(""));
    });
  });
}

async function docker(
  args: string[],
  maxBuffer = 10 * 1024 * 1024,
): Promise<{ stdout: string; stderr: string }> {
  try {
    return await execFileAsync("docker", args, { maxBuffer, encoding: "utf8", windowsHide: true });
  } catch (error) {
    const stderr = (error as { stderr?: string }).stderr?.trim();
    // error.message includes the argv, and argv holds the stage credential.
    throw new Error(stderr || "docker command failed");
  }
}
