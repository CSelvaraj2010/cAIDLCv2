import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import {
  buildDelivery,
  environmentRecordSchema,
  pullRequestsFor,
  traceFiles,
  type DeliveryRecord,
  type EnvironmentRecord,
  type PullRequestPlan,
  type TracedFile,
  type WorkUnit,
} from "./delivery.js";
import type { PrStrategy } from "./space.js";

const exec = promisify(execFile);

export type LocalUnit = WorkUnit & {
  files: { path: string; body: string }[];
};

export type LocalPullRequest = PullRequestPlan & {
  files: TracedFile[];
};

/**
 * Opens one git pull-request ref per planned request that changes a file.
 * A unit with no snapshotted file does not get a commit. The orchestrator runs
 * this on the host. The sandbox does not receive the remote.
 */
export async function openLocalPullRequests(input: {
  work: string;
  remote: string;
  strategy: PrStrategy;
  units: readonly LocalUnit[];
}): Promise<LocalPullRequest[]> {
  const work = path.resolve(input.work);
  const remote = path.resolve(input.remote);
  await mkdir(remote, { recursive: true });
  await mkdir(work, { recursive: true });
  await git(remote, ["init", "--bare"]);
  await git(work, ["init"]);
  await git(work, ["config", "user.email", "caidlc@example.com"]);
  await git(work, ["config", "user.name", "caidlc"]);
  await writeFile(path.join(work, "README.md"), "base\n");
  await git(work, ["add", "--", "README.md"]);
  await git(work, ["commit", "-m", "base"]);
  await git(work, ["branch", "-M", "main"]);
  await git(work, ["remote", "add", "origin", remote]);
  await git(work, ["push", "-u", "origin", "main"]);
  const plans = pullRequestsFor(
    input.strategy,
    input.units.map((unit) => ({ id: unit.id, title: unit.title })),
  );
  const opened: LocalPullRequest[] = [];
  for (const plan of plans) {
    const branch = `pr-${plan.id}`;
    await git(work, ["checkout", "-B", branch, "main"]);
    const declared: { id: string; paths: string[] }[] = [];
    for (const unitId of plan.unitIds) {
      const unit = input.units.find((item) => item.id === unitId);
      if (!unit) {
        throw new Error(`Unit ${unitId} is not in the run`);
      }
      const paths: string[] = [];
      for (const file of unit.files) {
        const relative = safeRelative(file.path);
        const full = path.resolve(work, relative);
        if (!full.startsWith(`${work}${path.sep}`)) {
          throw new Error(`Refusing path ${file.path}`);
        }
        await mkdir(path.dirname(full), { recursive: true });
        await writeFile(full, file.body);
        await git(work, ["add", "--", relative]);
        paths.push(relative);
      }
      declared.push({ id: unit.id, paths });
    }
    const status = await git(work, ["status", "--porcelain"]);
    if (status.trim().length === 0) {
      await git(work, ["checkout", "main"]);
      continue;
    }
    await git(work, ["commit", "-m", plan.id]);
    await git(work, ["push", "-u", "origin", branch]);
    const number = opened.length + 1;
    await git(work, ["push", "origin", `${branch}:refs/pull/${number}/head`]);
    const diff = await git(work, ["diff", "--name-only", "main...HEAD"]);
    const changed = diff
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    opened.push({
      id: String(number),
      unitIds: plan.unitIds,
      head: branch,
      files: traceFiles(declared, changed),
    });
  }
  return opened;
}

/**
 * Opens the local pull-request refs for snapshotted units and returns the record to store.
 * Heads and traced files come from that opener. A unit that declared a file and traced nothing fails.
 */
export async function openRecordedDelivery(input: {
  work: string;
  remote: string;
  strategy: PrStrategy;
  units: readonly LocalUnit[];
  environments: readonly EnvironmentRecord[];
}): Promise<DeliveryRecord> {
  const units = input.units.map((unit) => ({
    id: unit.id,
    title: unit.title,
    files: unit.files.map((file) => ({ path: file.path, body: file.body })),
  }));
  const environments = input.environments.map((environment) => environmentRecordSchema.parse(environment));
  const declared = units.reduce((count, unit) => count + unit.files.length, 0);
  if (declared === 0) {
    return buildDelivery({
      units: units.map(({ id, title }) => ({ id, title })),
      strategy: input.strategy,
      files: [],
      environments,
      pullRequests: [],
    });
  }
  const opened = await openLocalPullRequests({
    work: input.work,
    remote: input.remote,
    strategy: input.strategy,
    units,
  });
  const files = opened.flatMap((request) => request.files);
  if (files.length === 0) {
    throw new Error("Pull request opened with no traced files");
  }
  return buildDelivery({
    units: units.map(({ id, title }) => ({ id, title })),
    strategy: input.strategy,
    files,
    environments,
    pullRequests: opened.map((request) => ({
      id: request.id,
      unitIds: request.unitIds,
      head: request.head,
    })),
  });
}

function safeRelative(filePath: string): string {
  if (filePath.includes("\\") || path.isAbsolute(filePath) || filePath.split("/").includes("..")) {
    throw new Error(`Refusing path ${filePath}`);
  }
  return filePath;
}

async function git(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await exec("git", args, { cwd, windowsHide: true });
    return stdout;
  } catch (error) {
    throw new Error(`git ${args.join(" ")} failed`, { cause: error });
  }
}
