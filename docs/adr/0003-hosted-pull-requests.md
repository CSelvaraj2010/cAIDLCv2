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
