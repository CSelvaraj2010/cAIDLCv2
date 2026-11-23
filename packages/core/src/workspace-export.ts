import { createHash } from "node:crypto";
import type { StageStatus } from "./execution.js";
import { stageCheckbox } from "./execution.js";

/**
 * Workspace export (slice 23): an intent's record as a ZIP a person can open in a coding CLI and continue
 * from, as the Collaborative sample's Export does. One-way: nothing in it syncs back. Source code,
 * credentials, in-progress stage work and raw logs are never included.
 */

export const harnesses = ["claude", "codex", "kiro-cli", "kiro-ide", "opencode"] as const;

export type Harness = (typeof harnesses)[number];

export type HarnessLayout = {
  label: string;
  /** The harness's own config folder. */
  dir: string;
  agentsDir: string;
  rulesDir: string;
  /** The file the CLI reads first in the project root. */
  rootFile: string;
};

/** Where each CLI looks for agents, rules and its root instructions. */
export const harnessLayouts: Record<Harness, HarnessLayout> = {
  claude: { label: "Claude Code", dir: ".claude", agentsDir: ".claude/agents", rulesDir: ".claude/rules", rootFile: "CLAUDE.md" },
  codex: { label: "Codex", dir: ".codex", agentsDir: ".codex/agents", rulesDir: ".codex/rules", rootFile: "AGENTS.md" },
  "kiro-cli": { label: "Kiro CLI", dir: ".kiro", agentsDir: ".kiro/agents", rulesDir: ".kiro/steering", rootFile: "AGENTS.md" },
  "kiro-ide": { label: "Kiro IDE", dir: ".kiro", agentsDir: ".kiro/agents", rulesDir: ".kiro/steering", rootFile: "AGENTS.md" },
  opencode: { label: "OpenCode", dir: ".opencode", agentsDir: ".opencode/agent", rulesDir: ".opencode/rules", rootFile: "AGENTS.md" },
};

export function isHarness(value: unknown): value is Harness {
  return typeof value === "string" && (harnesses as readonly string[]).includes(value);
}

/** The record folder upstream AI-DLC writes into. */
export const RECORD_DIR = "aidlc-docs";

export type StateStage = {
  stageId: string;
  phaseId: string;
  status: StageStatus;
  /** False for a stage the scope or a person turned off. */
  execute: boolean;
  skipReason?: string | null;
};

export type StateInput = {
  intentText: string;
  scopeId: string | null;
  startedAt: string;
  depth: string | null;
  testStrategy: string | null;
  phases: readonly string[];
  stages: readonly StateStage[];
  runStatus: string;
  /** "current state", or "latest completed checkpoint" for a run that is still working. */
  checkpoint: string;
  revisionCount: number;
  exportedAt: string;
};

const titleCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * aidlc-state.md in upstream's section and field contract (state-template.md, State Version 8), filled
 * from the run's records. Fields the platform does not track are written as their empty form.
 */
export function aidlcStateFile(input: StateInput): string {
  const running = input.stages.filter((stage) => stage.execute);
  const completed = running.filter((stage) => stage.status === "SUCCEEDED").length;
  const current = running.find((stage) => stage.status !== "SUCCEEDED" && stage.status !== "SKIPPED");
  const preview = input.intentText.trim().split(/\r?\n/)[0]?.slice(0, 200) ?? "";
  const lines: string[] = [
    "# AI-DLC State Tracking",
    "",
    "## Project Information",
    `- **Project**: ${preview}`,
    "- **Project Description Source**: project-description.json",
    `- **Scope**: ${input.scopeId ?? ""}`,
    `- **Start Date**: ${input.startedAt}`,
    "- **State Version**: 8",
    "",
    "## Scope Configuration",
    `- **Stages to Execute**: ${running.map((stage) => stage.stageId).join(", ") || "none"}`,
    `- **Stages to Skip**: ${
      input.stages
        .filter((stage) => !stage.execute)
        .map((stage) => (stage.skipReason ? `${stage.stageId} (${stage.skipReason})` : stage.stageId))
        .join(", ") || "none"
    }`,
    `- **Depth**: ${input.depth ? titleCase(input.depth) : ""}`,
    `- **Test Strategy**: ${input.testStrategy ? titleCase(input.testStrategy) : ""}`,
    "",
    "## Execution Plan Summary",
    `- **Total Stages**: ${running.length}`,
    `- **Completed**: ${completed}`,
    `- **In Progress**: ${current?.stageId ?? ""}`,
    "",
    "## Runtime State",
    `- **Revision Count**: ${input.revisionCount}`,
    "",
    "## Phase Progress",
    "<!-- Status values: Pending, Active, Verified, Skipped -->",
    "",
  ];
  for (const phase of input.phases) {
    const inPhase = input.stages.filter((stage) => stage.phaseId === phase);
    if (inPhase.length === 0) continue;
    const executed = inPhase.filter((stage) => stage.execute);
    const state =
      executed.length === 0
        ? "Skipped"
        : executed.every((stage) => stage.status === "SUCCEEDED" || stage.status === "SKIPPED")
          ? "Verified"
          : executed.some((stage) => stage.status !== "PENDING")
            ? "Active"
            : "Pending";
    lines.push(`- **${titleCase(phase)}**: ${state}`);
  }
  lines.push("", "## Stage Progress", "<!-- Checkbox states: [ ] pending, [-] in-progress, [?] awaiting approval, [R] revising, [x] completed, [S] skipped -->", "");
  for (const phase of input.phases) {
    const inPhase = input.stages.filter((stage) => stage.phaseId === phase);
    if (inPhase.length === 0) continue;
    lines.push(`### ${phase.toUpperCase()} PHASE`);
    for (const stage of inPhase) {
      const box = stage.execute ? stageCheckbox(stage.status) : "[S]";
      lines.push(`- ${box} ${stage.stageId} — ${stage.execute ? "EXECUTE" : `SKIP${stage.skipReason ? `: ${stage.skipReason}` : ""}`}`);
    }
    lines.push("");
  }
  lines.push(
    "## Continuation",
    `- **Exported**: ${input.exportedAt} (${input.checkpoint})`,
    `- **Run Status**: ${input.runStatus}`,
    `- **Current Stage**: ${current?.stageId ?? "none, every planned stage is done"}`,
    "",
  );
  return lines.join("\n");
}

export type AuditEntry = { at: string; name: string; category: string; detail: string };

/** The workflow audit trail as upstream's audit blocks: one Timestamp and one Event line each, split by ---. */
export function auditTrail(entries: readonly AuditEntry[]): string {
  const blocks = entries.map((entry) =>
    [`**Timestamp**: ${entry.at}`, `**Event**: ${entry.name}`, `**Category**: ${entry.category}`, ...(entry.detail ? [`**Detail**: ${entry.detail}`] : [])].join(
      "\n",
    ),
  );
  return ["# AI-DLC Audit Trail", "", blocks.join("\n\n---\n\n"), ""].join("\n");
}

/** Removes any user name or password from a repository URL. A local path passes through unchanged. */
export function safeRepositoryUrl(url: string): string {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "file:" || parsed.protocol.length <= 2) return url;
    parsed.username = "";
    parsed.password = "";
    return parsed.toString();
  } catch {
    return url;
  }
}

export type ExportFile = { path: string; data: string | Uint8Array };

function bytesOf(data: string | Uint8Array): Buffer {
  return typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
}

/** export-manifest.json: every file's size and SHA-256, so a reader can check the ZIP is whole. */
export function exportManifest(files: readonly ExportFile[], meta: Record<string, unknown>): string {
  return `${JSON.stringify(
    {
      ...meta,
      files: files.map((file) => {
        const bytes = bytesOf(file.data);
        return { path: file.path, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
      }),
    },
    null,
    2,
  )}\n`;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = (CRC_TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** A path inside the ZIP: forward slashes, no leading slash, no parent segments. */
export function safeZipPath(path: string): string {
  const parts = path
    .replace(/\\/g, "/")
    .split("/")
    .filter((part) => part !== "" && part !== "." && part !== "..");
  if (parts.length === 0) throw new Error(`Empty path in export: ${path}`);
  return parts.join("/");
}

/**
 * A ZIP archive with every file stored (no compression), which every unzip tool reads. Records are
 * small text files, so compression would save little; a 4 GiB file or 65,535 entries are refused.
 */
export function zipStore(files: readonly ExportFile[], when = new Date()): Buffer {
  if (files.length > 0xfffe) throw new Error("Too many files for one export");
  const time = ((when.getHours() << 11) | (when.getMinutes() << 5) | Math.floor(when.getSeconds() / 2)) & 0xffff;
  const date = (((when.getFullYear() - 1980) << 9) | ((when.getMonth() + 1) << 5) | when.getDate()) & 0xffff;
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  const seen = new Set<string>();
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(safeZipPath(file.path), "utf8");
    if (seen.has(name.toString())) throw new Error(`Duplicate path in export: ${file.path}`);
    seen.add(name.toString());
    const data = bytesOf(file.data);
    if (data.length >= 0xffffffff) throw new Error(`File too large for the export: ${file.path}`);
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(0, 8); // stored
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(0, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    locals.push(local, name, data);
    centrals.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}
