# Hosted pull requests on GitHub and Azure DevOps

Status: accepted, 2026-11-16. It extends the delivery step in `docs/adr/0001-sample-models-on-postgres.md`.

The collaborative AI-DLC sample owns git in the engine. It works on an intent branch `aidlc/<title-slug>`, commits after every stage, and opens the pull request on the repository host. cAIDLCv2 opens the same refs on a local git remote (`openRecordedDelivery` and `openLocalPullRequests` in `@caidlc/core`). To mirror the sample, delivery opens real pull requests on GitHub and on Azure DevOps.

## Decision

- A Space binds each repository to one host: `github` or `azure-devops`. The binding names the repository and its base branch.
- Delivery keeps today's plan. `pullRequestsFor` still decides one pull request for `intent-pr` or one for each unit for `pr-per-unit`. Traced files and the empty-trace failure stay as they are.
- One provider interface opens the plan. The local remote stays as the provider for tests. A GitHub provider and an Azure DevOps provider push the branch and open the pull request through their REST APIs. Each returns the head and the pull-request URL, which the execution stores with the delivery record.
- Each opened pull request still records one `PR` integration wait.
- Credentials stay on the host. A GitHub App installation token, or an Azure DevOps service principal or PAT, is read by the worker at delivery time. The Sandbox, the Harness, and MCP never receive them, and they are not written to the session, the execution, or the workflow timeline.

Slice 3 (2026-11-16) built the engine-owned branch and per-stage commits on a local remote first: `packages/core/src/engine-git.ts`. The hosted providers here push that same branch.

## Consequences

- The branch name follows the sample: `aidlc/<intent-slug>` for `intent-pr`, and `aidlc/<intent-slug>--unit-<slug>` for `pr-per-unit`.
- Repository binding becomes a Space setting that Owner and Admin edit (`docs/adr/0002-collaboration-on-postgres.md`).
- Per-stage commits, and polling a `PR` wait until it merges, are separate slices. This decision does not add them.

## Considered options

- GitHub only. Rejected. Azure DevOps is needed too.
- GitLab. Not chosen now. The provider interface leaves room for it.

## Slice 24 (2026-11-22)

- The binding gained `host` (`local`, `github`; `azure-devops` is refused until slice 25). Bindings made earlier read as `local`.
- GitHub authenticates with a token: a fine-grained or classic personal access token, or an App installation token pasted as one. Minting App installation tokens from an App id and private key is not built yet. The space's GitHub token comes first, then the platform's `CAIDLC_GITHUB_TOKEN`.
- git receives the token only as an `http.extraHeader` in the command's environment (`GIT_CONFIG_COUNT`), never in a URL, on the command line, or in `.git/config`. The sandbox's checkout therefore carries no credential.
- `intent-pr` opens one pull request from the intent branch the stages committed to. `pr-per-unit` pushes `<intent branch>--unit-<unit>` with that unit's declared files on the base branch, as this ADR names it. An already open pull request for the same head is found and reused, so a retried delivery does not fail.
- The Changes tab links to the pull request and to GitHub's compare view, because the web app keeps no clone of a hosted repository.

## Slice 25 (2026-11-22)

- Azure DevOps binds by its HTTPS clone URL, `https://dev.azure.com/<org>/<project>/_git/<repo>` or the older `<org>.visualstudio.com` form. The portal's URL names the organization as a user (`https://org@dev.azure.com/...`); that name is dropped and the URL is stored without it. A URL with a password in it is refused.
- Azure DevOps authenticates with a personal access token that has Code (Read & write), sent as Basic auth with an empty user name, both to git (as the per-command header) and to the REST API (`api-version=7.1`). A service principal is not built yet.
- An already active pull request for the same source and target (TF401179) is found and reused. An unauthenticated call, which Azure DevOps answers with 203 and a sign-in page instead of 401, is reported as a refused token.
- The Changes tab links to the pull request and to the repository's branch comparison.

## Slice 26 (2026-11-23)

- A `PR` wait now moves from `OPEN` to `MERGED` or `CLOSED`. The worker checks open waits about once a minute (`CAIDLC_PR_POLL_SECONDS`, 0 turns it off; five minutes after the host could not be reached), and Check delivery checks a run now. GitHub reports `merged`; Azure DevOps reports `completed` (merged) or `abandoned` (closed). A local repository has no pull-request page, so its wait closes when the intent branch is already in the base branch's history.
- When every pull request of a run has merged, the worker answers the run's final gate ("Approved: every pull request merged."), so the run finishes and its Work card moves to Completed. A pull request closed without merging leaves the run waiting for a person.
- Hosted pull requests are keyed by the host's number, which the `PR` wait needs. A local repository's intent branch that changed files is recorded as its pull request when no unit refs were opened, as `intent-pr` is on a host.
- A failed delivery no longer fails the run: it holds at a `delivery-failed` gate with Retry (up to three times) or Skip (finish without the pull requests). The Review board shows it under Needs retry.
