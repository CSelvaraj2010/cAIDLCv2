import { buildDelivery, environmentRecordSchema, pullRequestsFor, traceFiles, type DeliveryRecord, type EnvironmentRecord } from "./delivery.js";
import { branchChanges, publishUnitBranch, type GitAuth } from "./engine-git.js";
import { azureDevOpsRepository, githubRepository, type RepositoryHost } from "./repository.js";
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
  /** Where a pull request stands now (slice 26): open, merged, or closed without merging. */
  status?(number: number): Promise<PullRequestState>;
}

export type PullRequestState = "open" | "merged" | "closed";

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
    async status(number) {
      const response = await call(`${base}/pulls/${number}`, { method: "GET", headers });
      if (!response.ok) throw await failure(response, `read pull request #${number}`);
      const pull = (await response.json()) as { state: string; merged?: boolean; merged_at?: string | null };
      if (pull.merged || pull.merged_at) return "merged";
      return pull.state === "closed" ? "closed" : "open";
    },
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

const AZURE_API = "api-version=7.1";

/**
 * Azure DevOps Repos with a personal access token (slice 25). The token needs Code (Read & write); it is
 * sent as Basic auth with an empty user name, as Azure DevOps expects for a PAT.
 */
export function azureDevOpsProvider(input: { url: string; token: string; fetch?: Fetch }): PullRequestProvider {
  const repository = azureDevOpsRepository(input.url);
  if (!repository) throw new ProviderError(400, "Not an Azure DevOps repository URL");
  const call = (input.fetch ?? (fetch as unknown as Fetch)) as Fetch;
  const headers = {
    accept: "application/json",
    authorization: `Basic ${Buffer.from(`:${input.token}`).toString("base64")}`,
    "user-agent": "caidlc",
  };
  const base = `${repository.apiBase}/${encodeURIComponent(repository.project)}/_apis/git/repositories/${encodeURIComponent(repository.repo)}`;
  const pageOf = (id: number) => `${repository.webBase}/pullrequest/${id}`;
  const failure = async (response: { status: number; json(): Promise<unknown> }, doing: string) => {
    const body = (await response.json().catch(() => ({}))) as { message?: string };
    const reason =
      response.status === 401 || response.status === 203
        ? "the Azure DevOps token was refused"
        : response.status === 403
          ? "the Azure DevOps token may not do this (it needs Code: Read & write on this project)"
          : response.status === 404
            ? "Azure DevOps found no such project, repository or branch for this token"
            : (body.message ?? `Azure DevOps answered ${response.status}`);
    return new ProviderError(response.status, `Could not ${doing}: ${reason}`);
  };
  const ref = (branch: string) => `refs/heads/${branch}`;
  return {
    host: "azure-devops",
    async status(number) {
      const response = await call(`${base}/pullrequests/${number}?${AZURE_API}`, { method: "GET", headers });
      if (!response.ok || response.status === 203) throw await failure(response, `read pull request ${number}`);
      const pull = (await response.json()) as { status: string };
      // completed is merged; abandoned is closed without merging.
      return pull.status === "completed" ? "merged" : pull.status === "abandoned" ? "closed" : "open";
    },
    async check(branch) {
      const query = new URLSearchParams({ filter: `heads/${branch}` });
      const response = await call(`${base}/refs?${query.toString()}&${AZURE_API}`, { method: "GET", headers });
      // An unauthenticated call is answered 203 with a sign-in page, not 401.
      if (!response.ok || response.status === 203) throw await failure(response, `read ${repository.project}/${repository.repo}@${branch}`);
      const refs = (await response.json()) as { value?: { name: string }[] };
      if (!(refs.value ?? []).some((item) => item.name === ref(branch))) {
        throw await failure({ status: 404, json: async () => ({}) }, `read ${repository.project}/${repository.repo}@${branch}`);
      }
    },
    async open(request) {
      const response = await call(`${base}/pullrequests?${AZURE_API}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify({
          sourceRefName: ref(request.head),
          targetRefName: ref(request.base),
          title: request.title.slice(0, 400),
          description: request.body.slice(0, 4000),
        }),
      });
      if (response.ok && response.status !== 203) {
        const pull = (await response.json()) as { pullRequestId: number };
        return { number: pull.pullRequestId, url: pageOf(pull.pullRequestId), head: request.head, created: true };
      }
      if (response.status === 409) {
        // TF401179: an active pull request already exists for this source and target.
        const query = new URLSearchParams({
          "searchCriteria.sourceRefName": ref(request.head),
          "searchCriteria.targetRefName": ref(request.base),
          "searchCriteria.status": "active",
        });
        const listed = await call(`${base}/pullrequests?${query.toString()}&${AZURE_API}`, { method: "GET", headers });
        if (listed.ok) {
          const pulls = (await listed.json()) as { value?: { pullRequestId: number }[] };
          const existing = pulls.value?.[0];
          if (existing) return { number: existing.pullRequestId, url: pageOf(existing.pullRequestId), head: request.head, created: false };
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
        id: String(opened.number),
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
      pullRequests.push({ id: String(opened.number), unitIds: [unit.id], head, url: opened.url, number: opened.number, host: input.provider.host });
    }
  }
  if (declared > 0 && traced.length === 0) {
    throw new Error("Pull request opened with no traced files");
  }
  return buildDelivery({ units: summary, strategy: input.strategy, files: traced, environments, pullRequests });
}
