# Build order and progress

Resume from this file. `CONTEXT.md` is the glossary. `docs/prd.md` is the requirements. `docs/features.md` is the landed, aimed-at, and out lists. `docs/adr/0001-sample-models-on-postgres.md` is the architecture record. Private agent-memory files are not this handoff.

The eight slices have landed: memory templates, code knowledge base freshness and focused merge, units of work, real pull requests, git file traceability, environments, plan approval with summary confirmation and per-stage approval, and the harness CLIs `claude`, `codex`, and `opencode`. Construction lanes, integration waits, and execution metrics have landed after that list. Aimed at is membership with WorkOS AuthKit, real-time collaboration on Postgres and Docker (`docs/adr/0002-collaboration-on-postgres.md`), and hosted pull requests on GitHub and Azure DevOps (`docs/adr/0003-hosted-pull-requests.md`). The editable Composer with block forks and saved workflow versions (`docs/adr/0004-editable-composer-and-forks.md`, slices 28 to 30), tenants (`docs/adr/0010-tenants.md`, slices 31 to 31c), and parallel construction lanes (`docs/adr/0005-parallel-construction-lanes.md`, slices 32 and 33) have since landed. Kiro stays out. That is the same split as Landed, Aimed at, and Out in `docs/features.md`.

The host snapshots each unit's paths and bodies, and each `environment: name` line, before that stage's sandbox is destroyed. `deliver` calls `openRecordedDelivery`. That opens the local git refs and the execution stores the returned heads, traced files, and environments. `intent-pr` is one pull request. `pr-per-unit` is one pull request per unit. A declared file with an empty trace fails delivery. A unit with no snapshotted file stays on the run, and `pr-per-unit` does not open a pull request for it. Summary confirmation parks after that single destroy.

## Build sequence

The parity build order is the Build sequence section of the shared assessment doc, https://claude.ai/artifact/39JN7TsvaipWr34ebMaYpR. It is the Plan to bridge the gap section: 35 slices in eight milestones (Jira is slice 27b, after Linear in slice 27; the board toggles are slice 20b), each with an exit line that one paid run checks. Take slices in that order.

Milestone 0 makes a stage do real work: the worker daemon and control API, a real stage runtime, engine-owned git on a local remote, and the upstream stage states and event names. Its exit is paid runs of `bugfix` and `poc` that produce real commits on a test repository. Milestone 1 is the live intent channel, WorkOS identity and members, the shell, and the read-only session view. Milestone 2 is structured gates, the reviewer, questions, cancel, and retry. Issue tracking is Linear first, then Jira (`docs/adr/0006-issue-tracking-linear-then-jira.md`).

The UI is a Mastra Factory-style shell: Overview, Work, Review, Intake, Workflows, and Settings, with a session view per intent. Every Collaborative AI-DLC UI feature keeps its label and has a place in that shell. The UI design section of the same doc holds the feature preservation matrix. Check a screen against that matrix before calling it done.

Slice 9b, added at the user's request before slice 9's views, moved the shell onto shadcn's sidebar-07 block and split navigation in two: the Space group (tenant: Work, Review, Intake, Space settings) and the Platform group (platform admins: Workflows, Platform settings, under `/platform`). New screens go in one group or the other.

Slices 9c and 9d also came before slice 9. 9c upgrades Next.js to 16.4.6 for GHSA-mfr8-8qww-v76h. 9d gives each AI-DLC phase a colour, keeps amber for gates, and uses brand indigo for platform pages. New screens take colours from `apps/web/lib/phase.ts`, not raw Tailwind hues.

Slice 9e moved every package to Zod 4.6.7 for GHSA-mrhx-c7xc-m3w5 (high). Zod 3 has no fix. In Zod 4, `z.record` takes a key schema: write `z.record(z.string(), value)`. `@anthropic-ai/sandbox-runtime` still declares Zod 3, so `pnpm-workspace.yaml` overrides it to Zod 4; drop the override once upstream moves. The only audit finding left is a moderate `minimatch` issue in dev tooling (eslint, shadcn).

Slice 10 began Milestone 2. A gate answer is now a structured decision, and a stage can be revised up to 3 times. Step ids inside the stage loop come from `id(name)`, which adds `~rN` after revision 0; a new step in the loop must use it, or a revision would replay the first run's cached result. The web app answers gates through the worker's control API (`apps/web/lib/worker.ts`), so `apps/web/.env.local` needs `CAIDLC_WORKER_URL` and `CAIDLC_WORKER_TOKEN`.

Slice 11 added stage reviewers. In this pin every reviewed stage declares `review_class: advisory`, and no stock scope sets `review_cap: adversarial`, so the adversarial loop in the engine is built but untested: tests cover the class and cap rules, and no stock run reaches the loop. The first scope or stage that asks for adversarial review should get a run that checks it.

Slice 12 added phase-boundary verification (engine version 5). The stage that closes a phase runs a `verify-phase` step after its approval; a FAIL opens a `phase:<phase>` gate. Traceability comes from the knowledge graph, so it only covers what stages wrote as structured `requirements`, `stories` and `mappings` blocks; upstream's per-stage `traceability.json` and code-to-design checks are not read yet. Request changes at a phase gate revises the closing stage, not the stage that owns the gap: sending work back to an earlier stage needs the rewind in slice 21.

Slice 13 added stage questions (engine version 6). Only the `claude` CLI is resumable; give `codex` and `opencode` the tool only after checking `codex exec resume` and `opencode --session` the same way. Inside the stage loop, read a step result outside a step body only through `?.`: while a run replays parked, later steps return undefined, and an unguarded read (`selected.cli`) recorded an error on a completed run before it was fixed. The worker hands pg-workflows its own pool and listens for pg-boss `error` events; without a listener a reset connection exits the process.

Slice 14 added write-mode sensors (engine version 7). They run once per stage on the changed files, not on each write as upstream's PostToolUse hook does. A checkout has no `node_modules` and the sandbox has no network, so `type-check` in a project with dependencies will usually be INCONCLUSIVE until a later slice installs dependencies before the stage (or caches them).

Slice 15 holds a failed stage at a gate (engine version 8). A new step inside the stage loop must go through `guard()`, not `step.run()`, or its failure fails the whole run again. Milestone 2 is complete; its exit was met across the slice 10 to 15 runs. Next is Milestone 3, slice 16.

Slice 16 added drafts and Compose (engine version 9). The worker now depends on `@anthropic-ai/sdk` 1.4.0 for Compose with AI; it uses the space's model and does not send `fallbacks`, because the space can name a model without server-side fallback, so a refusal shows as an error on the card. Milestone 3's exit (two members compose a draft together, start it, and discuss an artifact) needs slices 17 and 18.

Slice 17 hosts draft co-editing on the realtime server, which now depends on `@caidlc/space`, `yjs` 13.6.33, `y-protocols` 1.0.7 and `lib0` 0.2.119; the web app uses `y-websocket` 3.1.0 as the client. Restart the realtime server when its code changes. Its `close()` now ends open sockets first, so shutdown no longer waits on them. Milestone 3's exit needs two real members on one draft (two accounts on port 3000) and slice 18 for discussions.

Slice 18 added discussions. Their tables carry `execution_id`, so the slice 5 notice trigger pushes them live; the realtime server's row loader returns only a marker for them. Milestone 3's exit (two members compose a draft together, start it, and discuss an artifact) can now be checked with two accounts on port 3000.

Slice 19 added `CAIDLC_SECRET_KEY` to the root `.env` (generated, gitignored); the web app encrypts with it and the worker decrypts with it, so both must share it, and rotating it makes stored keys unreadable (set them again). Platform-level keys stay in the worker's environment until slice 31. Nothing reads the GitHub, Azure DevOps, Linear or Jira keys yet.

Slice 19b reshaped the session view at the user's request (no engine change). The CLI's `start` now also accepts `--scope <id>` and refuses intent text that starts with `--`: a Milestone 1 run had been started with the text "--scope" because the flag was not understood.

Slice 20 added notifications (no engine version change: the notice is sent inside steps that already exist and is keyed `<runId>:<gate>` so a replayed step never repeats it). The web app and the worker both create the `notifications` table on first use. Only runs started from the web app carry `startedBy`, so CLI runs notify no one. Email and chat delivery are not built.

Slice 20b added the Work board toggles from ADR 0007 (no engine version change). Both live in a new `automation` jsonb column on `spaces` and on `executions`, so a run keeps the copy it opened with. The pin step caches the run's Auto-approve value; runs pinned earlier cached none and still wait at plan approval. `express` and `poc` have no plan approval gate, so the toggle does nothing for them. Auto-starting accepted Intake issues waits for slice 27, which builds the accept step.

Slice 21 added steering (ADR 0008, no engine version change). The spike found an in-place rewind of a pg-workflows run impractical: every step and gate id would need a pass suffix, `execution_questions` would collide on its key, and a finished run could not be rewound. A restart is therefore a new run of the same intent (same session), so artifacts, being per session, carry over naturally. `ArtifactStore.retireExcept` and `Graph.retire` are optional on the interfaces; the in-memory test fakes do not implement them. Artifact versions now number from the highest stored version, not the highest current one, because a restart retires every current version first. Cancelled runs no longer show their last open gate as waiting. The live check's stages changed no files, so a restart seeded from an earlier commit is covered only by the engine code path, not a live run. Revise answer is covered by worker tests, not a live run, because the run asked no questions.

Slice 22 added the Audit tab and filled gaps in Cost & time (no engine change). Agents' MCP tool calls are recorded in `execution_mcp_calls` with the tool, an id-like target (never what was written), success and duration; runs before this slice have none. Reviewer usage had been recorded under `<stage>~reviewN` and silently left out of the totals; it now counts under its stage. Stage durations are written as metrics only when a run ends, so agent time falls back to each stage's span less its waits while a run is in progress. A stage summary is prose and has no sections, so derivation health flags only typed documents with none. Compose with AI's spend happens on a draft, not a run, and is not shown.

Slice 23 added the workspace export (no engine change). The ZIP is built in the web app with a small stored-ZIP writer in core (no compression, no new dependency). The download link is signed with CAIDLC_SECRET_KEY and lasts 15 minutes, and the route still checks membership. The per-CLI folders are this platform's mapping of each tool's conventions; upstream's installer is not vendored, so they are not checked against it. aidlc-state.md leaves Depth and Test Strategy empty, because the run's input is kept only by the engine. The live check used a signed link from a script, because the browser extension was not connected; the Export menu itself was not clicked.

Slice 24 added hosted pull requests on GitHub (no engine version change: the deliver step picks the hosted path only for a binding whose host is github, and branches opened earlier have no host and stay local). The GitHub token stays on the worker; see the slice 24 notes in ADR 0003. The live check ran only on the local repository, confirming that checkout and per-stage commits still work with the new auth parameter. A real GitHub pull request needs a repository and a token from the user, so Milestone 5's GitHub half is not yet checked live.

Slice 25 added Azure DevOps as a repository host (no engine change; it reuses slice 24's provider interface and hosted delivery). Only a personal access token is supported; a service principal is not built. Like GitHub, it is unit-tested against a fake REST API and real local git, and not yet run against Azure DevOps itself, which needs a project and a token from the user.

Slice 26 added the Review board and pull-request waits until merge (no engine version change: the deliver step's success is cached for runs already past it, so they never reach the new delivery-failed gate). It also fixed a slice 24 bug: hosted pull requests were recorded with ids like `intent`, which the PR wait's numeric id refused, so the step after a hosted delivery would have failed; they are now keyed by the host's number. Stopping a background task stops only its shell wrapper on Windows; the proof driver kept answering gates until its node process was stopped. GitHub and Azure DevOps merge detection is unit-tested only, since neither host has been bound yet.

Slice 27 added Linear intake and lifecycle comments (no engine version change: the new tracker-linked event and tracker-sync step run only for a run whose input names a tracker). Linear is unit-tested against a fake GraphQL API; with no Linear workspace bound, the live check covered only the empty states of Intake and Trackers and the worker's routes. Set CAIDLC_WEB_URL so the issue comments link to the right host (it defaults to http://localhost:3000).

Slice 27b added Jira Cloud behind slice 27's tracker interface (no engine change; the run's tracker carries its kind). It uses an API token with the account's email; a Jira OAuth grant is not built. Like Linear, it is unit-tested against a fake REST API and not yet run against a real Jira site. Milestone 5 now has every slice built; its exit still needs real GitHub and Azure DevOps pull requests, which need the user's repositories and tokens.

Slice 28 added catalog writes (ADR 0004; no engine version change, because a run with no `input.workflow` walks the `SYSTEM` baseline as before). A saved version pins each stage, scope and rule to a fork or `SYSTEM` version, so later fork edits never change it. The catalog's Postgres test creates its own schema, so it is safe to run against the local database.

Slice 29 added the editable Composer. Client components import `@caidlc/core/composer-insights`, not the `@caidlc/core` barrel, which would pull `node:child_process` into the browser bundle.

Slice 30 added the workflow choice per space (baseline, latest saved, or pinned), which completes Milestone 6. A start that names no version uses the space's choice, and a pinned version the catalog no longer holds is refused with 409.

Slice 31 added Platform settings (ADR 0009). Slices 31b and 31c then made every Platform concept belong to a tenant (ADR 0010): a tenant is an organisation that owns its spaces, its settings, keys, forks and saved versions; operators are install-wide and only create tenants. The migrations put every existing space, the slice 31 settings, the platform keys, and the `default`-owned catalog rows and pins in a `default` tenant, and made platform admins operators and default-tenant admins. The catalog's foreign keys are dropped and restored around the owner move. Run the membership tests with `--test-concurrency=1`, because they create the same tables. Build any new Platform concept per tenant.

Slice 32 added construction lanes (engine version 10; `RESUMABLE_ENGINE_VERSION` stays 9, and runs pinned before 10 run their units in sequence). A pg-workflows step holds its run's row lock for the whole step and a run waits on one event at a time, so each lane is a child run on a second engine with its own pg-boss schema (`pgboss_v12_caidlc_lanes`) and `CAIDLC_LANE_WORKERS` workers (default 8); intents keep one worker, since more brings back the gate-answer race. The parent waits on lanes with `step.poll` (at least 30 s), which parks it; a parked poll returns no data, so read it only through `?.`. Step ids are parsed from the handler source, only on an object named `step`, and duplicates are refused, so a lane workflow ends with a `lane-finished` step.

Slice 33 added the lane gates (`lanes:skeleton`, `lanes:batch@w`, `lanes:halt@n`), the Lanes tab, and Repair execution (`POST /intents/:id/repair`). A retried lane's stages number their attempts after the earlier ones, so metrics stay one per attempt.

Slice 34 surfaced tracker delivery on Review and Intake and added Retry tracker sync (`POST /intents/:id/sync-tracker`). The state is read from the run's events (`trackerStatusOf`), not stored. Like slices 27 and 27b it is not checked against real Linear or Jira, which would post on the user's issues.

Slice 35 closed the Space settings gaps: General > Runs (park release 0 to 900 s, max parallel units, pull requests) and Source Control's Verify (`POST /repository/verify`, `space_repositories.verified_at`). Every planned slice is now built. Still unchecked live, because they need the user's accounts: real GitHub and Azure DevOps pull requests (Milestone 5's exit), posting to Linear and Jira, and a two-account WorkOS sign-in (Milestone 3's exit).

The reassessment found that a stage cannot yet do real work on a repository. The `claude` command is the loop in `packages/sandbox/docker/image/harness.mjs`: at most 8 turns, 2,048 output tokens a turn, and the first 4,000 characters of the stage body. It is not Claude Code. The workspace holds only `stage.md`, with no repository checkout. The stage image installs the Anthropic SDK, an MCP client, and undici, so `codex exec` and `opencode run` have no binary to run. That was confirmed on 2026-11-16 in a `caidlc-stage:local` container with no network: `codex`, `opencode`, `claude`, and `git` are not found, and both commands exit 127. The Landed lines in `docs/features.md` now say so. Slice 2a replaced that loop with the real CLIs, an assembled prompt, streamed output, and token and cost capture. The repository checkout is slice 2b.

A slice that changes a workflow step ships with a version guard. Do not resume a run that parked before it.

## Already in the tree

The landed list in `docs/features.md` is what this tree already does, through slice 35. The workflow steps live in `packages/workflow/src/intent.ts`. The only caller is `apps/worker/src/compose.ts`. Worker commands live in `apps/worker/src/main.ts`:

```
pnpm --filter @caidlc/worker dev serve
pnpm --filter @caidlc/worker dev start "the intent" [scopeId]
pnpm --filter @caidlc/worker dev status <runId>
pnpm --filter @caidlc/worker dev answer <runId> "the answer"
pnpm --filter @caidlc/worker dev learn <runId> <stageId> "<selections json>"
pnpm --filter @caidlc/worker dev cancel <runId>
pnpm --filter @caidlc/worker dev repo <absolute path to a local git repository> [baseBranch] [name]
pnpm --filter @caidlc/worker dev mcp
pnpm --filter @caidlc/realtime dev
pnpm --filter web dev
```

Step-by-step WorkOS and live-update setup is in `docs/setup-workos.md`. The web app reads WorkOS settings from `apps/web/.env.local`: `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `WORKOS_COOKIE_PASSWORD` (32+ characters), `NEXT_PUBLIC_WORKOS_REDIRECT_URI` (for example `http://localhost:3000/callback`), and `CAIDLC_BOOTSTRAP_ADMIN_EMAIL`. In the WorkOS dashboard, add that redirect URI and `http://localhost:3000/sign-in` as the initiate login URI. Without them every page shows `/setup`. `CAIDLC_AUTH=off` runs a local operator for development on one machine.

`serve` keeps one engine running and opens the control API on `127.0.0.1:4100` (`CAIDLC_WORKER_HOST`, `CAIDLC_WORKER_PORT`). It needs `CAIDLC_WORKER_TOKEN`, at least 32 characters. With `CAIDLC_WORKER_URL` and `CAIDLC_WORKER_TOKEN` set, `start`, `status`, `answer`, `learn`, and `cancel` call that running worker. Without them they run in their own process, as before. The routes are in `apps/worker/src/server.ts`.

```
```

The sensor, learnings, template, code-knowledge freshness, delivery, pause, and CLI slices were checked with the package tests and typechecks below. The pull-request checks create their own local git remote. Those checks did not migrate a live database, start a paid stage, or open a hosted pull request. `@caidlc/execution` has no test script. `@caidlc/memory` and `@caidlc/workflow` have check-types and no test script. Learning SQL is `create table if not exists` and was not applied to a live database in that check. This documentation pass did not migrate a database, start the worker, or start a paid stage. Do not invent a proof run, and do not resume an already-paused run: a resume would execute workflow steps that were added after that run parked.

## Where the code lives

pnpm `10.33.4`. Node `>=22.12.0`. Workspace globs are `apps/*`, `packages/*`, and `packages/sandbox/*`. Root package name is `caidlc`. `@caidlc/core` holds the Zod interfaces. Implementation packages depend on core. The worker wires them. The Composer depends on `@caidlc/catalog` and `@caidlc/core` and opens Postgres on the server.

| Path | Package | Role |
| --- | --- | --- |
| `apps/worker` | `@caidlc/worker` | Orchestrator process. Commands `start`, `answer`, `learn`, `mcp`. |
| `apps/web` | `web` | Web app: the shell, session view, settings, and the Composer (editable since slice 29, at `/tenant/workflows`). |
| `packages/core` | `@caidlc/core` | Shared interfaces, including sensor, learning, delivery, and pause rules. |
| `packages/session` | `@caidlc/session` | Session store. |
| `packages/workflow` | `@caidlc/workflow` | Intent workflow. Depends on `pg-workflows`. |
| `packages/plan` | `@caidlc/plan` | Loads the vendored methodology and compiles the baseline. |
| `packages/catalog` | `@caidlc/catalog` | Catalog store. |
| `packages/execution` | `@caidlc/execution` | Execution store. No test script. |
| `packages/artifact` | `@caidlc/artifact` | Artifact store. |
| `packages/graph` | `@caidlc/graph` | Knowledge-graph projection. |
| `packages/mcp` | `@caidlc/mcp` | MCP server for the Harness. |
| `packages/space` | `@caidlc/space` | Space and runtime settings. |
| `packages/codekb` | `@caidlc/codekb` | Code knowledge base. |
| `packages/knowledge` | `@caidlc/knowledge` | Domain knowledge. |
| `packages/memory` | `@caidlc/memory` | Practice files, stage diaries, learning candidates, and memory templates. Check-types only. |
| `packages/sandbox/docker` | `@caidlc/sandbox-docker` | Docker Sandbox. Stage image and `harness.mjs` live under `image/`. |
| `packages/sandbox/srt` | `@caidlc/sandbox-srt` | Host policy wrapper. |
| `vendor/aidlc-workflows/pin.json` | | Methodology pin. Repository `https://github.com/awslabs/aidlc-workflows`, commit `1ae04544090b6aff82c784af350a07ad485ccae2`. The workflow id is `aidlc-v2` (`SYSTEM_WORKFLOW_ID` in `@caidlc/core`). |

`packages/ui` is `@workspace/ui`. `packages/typescript-config` is `@caidlc/typescript-config`.

## How to check

From the repo root, the checks that already exist:

```
pnpm --filter @caidlc/core test
pnpm --filter @caidlc/core check-types
pnpm --filter @caidlc/memory check-types
pnpm --filter @caidlc/workflow check-types
pnpm --filter @caidlc/mcp test
pnpm --filter @caidlc/mcp check-types
pnpm --filter @caidlc/worker test
pnpm --filter @caidlc/worker check-types
pnpm --filter @caidlc/plan test
pnpm --filter @caidlc/graph test
pnpm --filter @caidlc/sandbox-docker test
pnpm --filter @caidlc/execution check-types
```

`pnpm test` and `pnpm check-types` run the Turbo tasks. Turbo `test` depends on `check-types`. There is no workspace `dev` task. The Composer dev script is `pnpm --filter web dev`.
