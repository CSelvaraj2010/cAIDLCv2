import { buildDelivery, environmentRecordSchema, pullRequestsFor, traceFiles, type DeliveryRecord, type EnvironmentRecord } from "./delivery.js";
import { branchChanges, publishUnitBranch, type GitAuth } from "./engine-git.js";
import { githubRepository, type RepositoryHost } from "./repository.js";
import type { PrStrategy } from "./space.js";

/**
 * Hosted pull requests (ADR 0003, slice 24). A provider opens a pull request on the repository host from a
 * branch the engine already pushed. Credentials stay inside the provider on the worker host: they are not
 * returned, logged, or written to any record.
 */
export type OpenedPullRequest = { number: number; url: string; head: string; created: boolean };

export interface PullRequestProvider {
  host: RepositoryHost;
  /** Opens a pull request from head into base, or returns the one already open for head. */
  open(input: { head: string; base: string; title: string; body: string }): Promise<OpenedPullRequest>;
  /** Whether the token can reach the repository and its base branch, for binding it. */
  check(base: string): Promise<void>;
}

/** A refusal from the host, with the token never in the message. */
export class ProviderError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
}>;

/** GitHub's REST API with a token (a fine-grained or classic personal access token, or an App installation token). */
export function githubProvider(input: { url: string; token: string; fetch?: Fetch }): PullRequestProvider {
  const repository = githubRepository(input.url);
  if (!repository) throw new ProviderError(400, "Not a GitHub repository URL");
  const call = (input.fetch ?? (fetch as unknown as Fetch)) as Fetch;
  const headers = {
    accept: "application/vnd.github+json",
    authorization: `Bearer ${input.token}`,
    "x-github-api-version": "2022-11-28",
    "user-agent": "caidlc",
  };
  const base = `${repository.apiBase}/repos/${encodeURIComponent(repository.owner)}/${encodeURIComponent(repository.repo)}`;
  const failure = async (response: { status: number; json(): Promise<unknown> }, doing: string) => {
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    const reason =
      response.status === 401
        ? "the GitHub token was refused"
        : response.status === 403
          ? "the GitHub token may not do this (check its repository access and the Pull requests and Contents permissions)"
          : response.status === 404
            ? "GitHub found no such repository or branch for this token"
            : (body.message ?? `GitHub answered ${response.status}`);
    return new ProviderError(response.status, `Could not ${doing}: ${reason}`);
  };
  return {
    host: "github",
    async check(branch) {
      const response = await call(`${base}/branches/${encodeURIComponent(branch)}`, { method: "GET", headers });
      if (!response.ok) throw await failure(response, `read ${repository.owner}/${repository.repo}@${branch}`);
    },
    async open(request) {
      const response = await call(`${base}/pulls`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({ title: request.title, head: request.head, base: request.base, body: request.body, maintainer_can_modify: false }),
      });
      if (response.ok) {
        const pull = (await response.json()) as { number: number; html_url: string };
        return { number: pull.number, url: pull.html_url, head: request.head, created: true };
      }
      if (response.status === 422) {
        // Already open for this branch: a retried delivery finds it instead of failing.
        const query = new URLSearchParams({ head: `${repository.owner}:${request.head}`, base: request.base, state: "open" });
        const listed = await call(`${base}/pulls?${query.toString()}`, { method: "GET", headers });
        if (listed.ok) {
          const pulls = (await listed.json()) as { number: number; html_url: string }[];
          const existing = pulls[0];
          if (existing) return { number: existing.number, url: existing.html_url, head: request.head, created: false };
        }
      }
      throw await failure(response, `open a pull request from ${request.head}`);
    },
  };
}

export type HostedUnit = { id: string; title: string; files: { path: string; body: string }[] };

/**
 * Delivery on a hosted repository: intent-pr opens one pull request from the intent branch the stages
 * committed to; pr-per-unit pushes `<intent branch>--unit-<unit>` with that unit's declared files on the
 * base branch and opens one pull request each. Traced files and the empty-trace failure are the same
 * as the local delivery's.
 */
export async function openHostedDelivery(input: {
  remote: string;
  auth: GitAuth | null;
  base: string;
  branch: string;
  strategy: PrStrategy;
  units: readonly HostedUnit[];
  environments: readonly EnvironmentRecord[];
  provider: PullRequestProvider;
  title: string;
  body: string;
  scratch: string;
}): Promise<DeliveryRecord> {
  const environments = input.environments.map((environment) => environmentRecordSchema.parse(environment));
  const declared = input.units.reduce((count, unit) => count + unit.files.length, 0);
  const summary = input.units.map(({ id, title }) => ({ id, title }));
  const plans = pullRequestsFor(input.strategy, summary);
  const pullRequests: { id: string; unitIds: string[]; head: string; url: string; number: number; host: RepositoryHost }[] = [];
  const traced: { unitId: string; path: string }[] = [];

  if (input.strategy === "intent-pr" || plans.length === 0) {
    const changed = await branchChanges({ remote: input.remote, base: input.base, branch: input.branch, scratch: `${input.scratch}-intent.git`, auth: input.auth });
    const files = traceFiles(
      input.units.map((unit) => ({ id: unit.id, paths: unit.files.map((file) => file.path) })),
      changed,
    );
    traced.push(...files);
    // A branch that changed something gets its pull request, even when no unit declared the files.
    if (changed.length > 0) {
      const opened = await input.provider.open({ head: input.branch, base: input.base, title: input.title, body: input.body });
      pullRequests.push({
        id: "intent",
        unitIds: plans[0]?.unitIds ?? [],
        head: input.branch,
        url: opened.url,
        number: opened.number,
        host: input.provider.host,
      });
    }
  } else {
    for (const plan of plans) {
      const unit = input.units.find((item) => item.id === plan.id);
      if (!unit || unit.files.length === 0) continue;
      const head = `${input.branch}--unit-${unit.id}`;
      const changed = await publishUnitBranch({
        remote: input.remote,
        base: input.base,
        branch: head,
        files: unit.files,
        dir: `${input.scratch}-${unit.id}`,
        message: `feat(${unit.id}): ${unit.title}`.slice(0, 100),
        auth: input.auth,
      });
      if (changed.length === 0) continue;
      traced.push(...traceFiles([{ id: unit.id, paths: unit.files.map((file) => file.path) }], changed));
      const opened = await input.provider.open({ head, base: input.base, title: `${input.title}: ${unit.title}`.slice(0, 250), body: input.body });
      pullRequests.push({ id: unit.id, unitIds: [unit.id], head, url: opened.url, number: opened.number, host: input.provider.host });
    }
  }
  if (declared > 0 && traced.length === 0) {
    throw new Error("Pull request opened with no traced files");
  }
  return buildDelivery({ units: summary, strategy: input.strategy, files: traced, environments, pullRequests });
}
