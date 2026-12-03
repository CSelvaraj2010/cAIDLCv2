# Verification and sample alignment

Consolidation checkpoint after slice 35, before the parity work. Two parts:

1. **Verification runbook**: how to check every landed feature, in the order a person uses them, with what each check expects and how far it has been proved so far.
2. **Alignment with the sample**: each feature in the Collaborative AI-DLC sample's *Using the platform* section (https://aws-samples.github.io/sample-collaborative-ai-dlc/using-the-platform/projects/ and the 14 pages after it), marked against this tree.

`docs/features.md` stays the list of what landed; this file is how to prove it and where it differs from the sample.

Status words used below:

| Status | Meaning |
| --- | --- |
| Live | Checked end to end on the local stack in a slice proof (see the slice's PR). |
| Unit | Covered by package tests against fakes or the real database; never run against the real outside service. |
| Account | Needs the user's account or permission (GitHub, Azure DevOps, Linear, Jira, WorkOS). |
| Open | Not yet checked. |

## Part 1: verification runbook

### 0. Preparation

- Services: Postgres (`caidlc-pg`), the worker (`npx tsx src/main.ts serve` in `apps/worker`, with the root `.env` sourced and `CAIDLC_WORKER_TOKEN` set), the realtime server (`apps/realtime`), and the web app (`pnpm --filter web build`, then `CAIDLC_AUTH=off npx next start -p 3100` for a local operator, or port 3000 with WorkOS for real sign-in).
- A local test repository with a `main` branch, bound in Space settings > Source Control.
- Use Haiku for proof runs (Space settings > Agent) and set it back to the space's usual model afterwards. Set parallelism back to 1 and park release to 300 after the lane checks.
- Keep a second browser profile for the two-member checks.

### 1. Automated checks (run first, every time)

```
pnpm check-types
pnpm --filter @caidlc/core test
pnpm --filter @caidlc/worker test
pnpm --filter @caidlc/catalog test
pnpm --filter @caidlc/membership test
pnpm --filter @caidlc/mcp test
pnpm --filter @caidlc/plan test
pnpm --filter @caidlc/graph test
pnpm --filter @caidlc/sandbox-docker test
pnpm --filter web build
```

Expected: all pass. At slice 50: core 200, worker 66, realtime 12, catalog 5, membership 5, mcp 17, plan 4, graph 8, sandbox-docker 4.

### 2. Scenario checks

Each scenario lists its steps, what to expect, the sample page it maps to, and its status.

**S1. Space and settings** (sample: Spaces and Settings). Status: Live (slices 19, 30, 35).
1. Open Space settings; every member sees the six tabs, only Owner or Admin can save.
2. General: rename; choose the workflow (baseline, latest saved, pinned); in Runs, try park release 1000 (refused), save 120 s and 3 units, then restore 300 s and 1.
3. Agent: pick CLI and model from those the tenant offers; set and clear a personal and a space model key and see which level a run would use (last four characters only).
4. Environment: add a deployment environment; pick a toolchain.
5. Source Control: bind the local repository ("Bind and verify"); press Verify and see "Last verified".
6. Members: invite by email, change a role; an Admin cannot create an Owner.
Expect: each save takes effect for the next run only (a running run keeps its snapshot, visible on its Audit tab).

**S2. Draft and Compose** (sample: Creating Intents, Real-time Collaboration). Status: Live (slices 16, 17); two real accounts Account.
1. New intent: enter the intent; it opens as a draft in Compose.
2. Compose with AI proposes a scope; switch scope; deselect a stage; attach a text file.
3. Open the same draft in a second profile: edits, scope and stage changes appear live with presence labels.
4. Start: the run is pinned to the space's workflow version ("Runs on ...") and stops at plan approval.

**S3. Gates, questions and steering** (sample: Observing Intents: human gates, steering and rewind). Status: Live (slices 10, 13, 21).
1. Plan approval: Reshape off two stages; approve.
2. Stage approval: Request changes with feedback; the stage revises (up to 3 times); approve.
3. Answer a stage question; later use Revise answer.
4. Restart from this stage with guidance; check the new run carries earlier stages and retires later artifacts.
5. Cancel a waiting run.

**S4. Failure and recovery** (sample: Recovering an Intent). Status: Live (slices 15, 19, 33).
1. Set a fake personal model key; start; the first stage fails and holds at Stage failed.
2. Remove the key; Retry stage succeeds as attempt 2 on the next key level.
3. Lanes: see S8 for halt-and-ask and Repair execution.

**S5. Observing** (sample: Observing Intents). Status: Live (slices 9, 22).
1. Progress tab: stage list, streamed output, timeline.
2. Outputs: work products by phase; Changes: committed files and branch.
3. Graph: products and relations; select one to highlight.
4. Cost & time: wall clock split, tokens, cost per stage, Gantt, sensor matrix.
5. Audit: pinned runtime, MCP reads and writes, derivation health, phase checks, audit log.

**S6. Discussions and notifications** (sample: Discussions). Status: Live with one identity (slices 18, 20, 47); unread between two members Unit. Slice 47 adds: resolve with a summary and an accepted message, unread that clears once the newest message is on screen, Markdown messages, and `@quorum` asks with Retry.
1. Discuss a work product; mention a member with `@`; reply from a second tab and see it arrive live.
2. Resolve, reopen, search; Redact as Owner.
3. Notifications: mention, gate waiting, stage failed, run finished; open one to jump to the run or thread.

**S7. Export** (sample: Exporting a Workspace). Status: Live (slice 23); the Export menu itself not clicked.
1. Export for each of Claude Code, Codex, Kiro CLI, Kiro IDE, OpenCode.
2. Unzip; check `export-manifest.json` sizes and SHA-256; no source code or credentials.
3. Reuse an expired or forged link: 410.

**S8. Parallel construction lanes** (sample: Observing Intents: parallel construction, engine gates; Recovering an Intent: Repair execution). Status: Live (slices 32, 33).
1. Space parallelism 2; a feature intent whose units-generation declares three units, one the walking skeleton.
2. Skeleton gate: choose Gate every batch; batch gate opens before each wave.
3. Force a conflict between two lanes: the run halts; Retry runs the lane again from the integrated branch.
4. Lanes tab: waves, skeleton, states, branches, the autonomy choice and who chose it.
5. Repair execution on a run with a lost lane marks it failed and halts.
Expect: `--no-ff` merges on the intent branch, per-lane durations, final approval completes the run.

**S9. Delivery and Review** (sample: Git and Tracker Integration: reviews, check and retry final delivery). Status: Live on a local repository (slice 26); GitHub and Azure DevOps Account.
1. A run reaches delivery: pull request refs open (intent PR or PR per unit).
2. Make the repository unreachable: Delivery failed gate; Retry delivery once it is back.
3. Merge the intent branch into main; Check delivery marks it merged and the run completes; the Review card moves to Merged.

**S10. Composer and workflow versions** (sample: Managing Workflows). Status: Live (slices 28 to 31c).
1. Tenant admin opens `/tenant/workflows`; drag a stage out of order (insight appears); reload (draft restored); save a version with a note.
2. Fork a block, edit it, revert it to SYSTEM.
3. Space settings: choose the saved version; a new intent runs on it.
4. Open an older version: read only.

**S11. Tenants** (no sample page; this tree's extension, ADR 0010). Status: Live (slices 31b, 31c).
1. Operator > Tenants: create a tenant with a first admin; its Main space appears under it in the switcher.
2. As that tenant: Users, Spaces, Agents list only its own; its Composer shows SYSTEM only.
3. Tenant keys: a run resolves personal, space, tenant, then environment, never another tenant's.
4. Delete the test tenant afterwards.

**S12. Work board, Intake and trackers** (sample: Creating Intents: import from tracker; Git and Tracker Integration: trackers). Status: board Live (slice 20b); trackers Unit + Account.
1. Board toggles: Auto-start refused without a default scope; with both on, a new intent starts and skips plan approval only.
2. Trackers (needs a throwaway Linear team or Jira project, with the user's permission): bind, list issues in Intake, Accept, run to delivery, see the issue comment; merge and see the close (Linear) or comment (Jira); break the key and use Retry tracker sync.

**S13. Identity** (sample: Spaces and Settings: roles; Real-time Collaboration: access). Status: Account (Milestone 3 exit).
1. Two WorkOS accounts on port 3000; bootstrap admin signs in first.
2. Invite the second account to a space; it sees only that space; a non-member gets 404 on a run and no live token.
3. Repeat S2 step 3 and S6 with the two accounts.

### 3. Results: run of 2026-11-27

S1 to S12 were run on the local stack (local operator, local test repository, Haiku for paid runs). Five model runs cost $0.11 in total. S13 and posting to Linear or Jira were not run: they need the user's accounts or permission.

| Scenario | Result | What was seen |
| --- | --- | --- |
| Automated | Pass | 267 tests across 8 packages; typecheck 20 of 20. After slice 36: 270 tests. |
| S1 Space settings | Pass | Park release 1000 refused by the server; 120 s and 3 units saved and restored; Verify updated "Last verified"; a deployment environment added and removed. |
| S2 Draft and Compose | Pass, with bug 1 | Text, scope, stage switches and an attachment synced live between two tabs with presence; Compose with AI suggested a scope and "Use this" applied it; the run stopped at plan approval on Haiku. |
| S3 Gates and steering | Pass | Reshape and a plan note; Request changes revised the stage (attempt 2, new commit, new gate `#r1`) and the requested sentence reached the file; Restart from this stage with guidance (earlier stages carried, plan approval first); Cancel. Revise answer is offered on a run that answered a question; it was not triggered, since no question came up. |
| S4 Failure and recovery | Pass, with finding 4 | A fake personal key failed the first stage and held the run; with the key removed, Retry stage succeeded as attempt 2 on the tenant key. |
| S5 Observing | Pass, with finding 3 | Outputs, Changes, Graph, Cost & time, Audit (40 graph tool calls) and Lanes render for a lane run. |
| S6 Discussions and notifications | Pass | Thread on a work product with an `@` mention from the picker; a reply from a second tab arrived live; Resolve, Reopen and Redact; gate notifications open the run. |
| S7 Export | Pass | All five harnesses export; 40 of 40 manifest entries match size and SHA-256; no credentials or `.git`; a forged link returns 410. |
| S8 Lanes | Pass, with finding 3 and 4 | Skeleton gate (Gate every batch); two lanes in parallel; a README conflict halted the run; Repair execution answered "Nothing needed repair"; Retry failed lanes; batch gate; attempt 2 integrated; three `--no-ff` merges; final approval completed the run. |
| S9 Delivery and Review | Pass | After the intent branch was merged into main, Check delivery marked it merged, the run finished, and its card moved to Merged. |
| S10 Composer | Pass | Out-of-order insight; the draft survived a reload; Discard cleared it; SYSTEM v1 opens read only. No version was saved (slices 29 and 30 proved save and run). |
| S11 Tenants | Pass | A new tenant's switcher group, Spaces, Users, Agents and Composer showed only its own; removed afterwards with a script, as there is no delete. |
| S12 Board and Intake | Pass | Auto-start refused without a default scope; with both toggles on, a new intent started at once and skipped plan approval only; Intake shows its empty state (no tracker bound). |

Findings, and what slice 36 did about them:

| # | Finding | Fix in slice 36 | Checked |
| --- | --- | --- | --- |
| 1 | Start intent opened the run page before the run existed: a 404 until reload (twice). | Start from Compose, Auto-start and Restart all wait up to 15 s for the run's record (`untilRecorded`). | Live: Start went straight to the run. |
| 2 | A stage turned off at plan approval showed as pending, and counted in "of N stages", until the run reached it. | The session reads the plan-approval answer: those stages count as skipped and are listed as "Turned off at plan approval". | Live. |
| 3 | Lane stages were all named "code-generation" (Progress, Cost & time); selecting one opened the parent stage, which read "Running" at a lane gate. | Stages are selected and loaded by instance (`code-generation--u1-base-module`) and show their lane; a stage holding at an open gate shows as waiting. | Live on the S8 run. |
| 4 | The Stage failed card said "Stage command exited 1" while the reason was "Invalid API key"; a lane conflict ended "git -c failed". | The sandbox adds the CLI's own error from its JSON stream; git failures name the subcommand past `-c`, and a merge conflict names the files. | Live for the key; unit tests on real git for the conflict. |
| 5 | A run the engine failed (worker died, job expired) stayed RUNNING and notified no one; no run ever got a "failed" notification. | A worker pass every minute (`CAIDLC_RUN_WATCH_SECONDS`) records `run-failed`, marks the run FAILED and sends a "Run failed" notification to its starter. | Unit test; live, it closed one stale RUNNING run. |
| 6 | Stale labels: "Platform admins edit versions"; keys fall back to "the platform's". | Tenant admins; personal, space, tenant, then the install. | Live. |

The five smaller items left open were fixed in slice 37:

| Item | Fix in slice 37 | Checked |
| --- | --- | --- |
| Redact's confirm button was also labelled "Redact". | It reads "Yes, redact", beside "Keep". | Live. |
| A lane run's Graph showed no relations. | That run's agents wrote no links; another lane run shows 7. The real fault was that lane products sat in the wrong phase column (their producer is `<stage>--<lane>`); they now file under their stage's phase, in the Graph and in the export, and a running run's export leaves out lanes still working. | Live. |
| Tenants could not be deleted from the UI. | Operator > Tenants deletes a tenant after its slug is typed: its spaces, admins, settings, keys and workflow versions, in one transaction. The default tenant and a tenant with runs are refused. | Database test; live create and delete, a wrong slug refused, no rows left. |
| The skeleton and batch gates had no "request changes" (the sample has it). | Request changes, up to 3 times, runs the lanes just integrated again, alone, from the intent branch with the feedback as a revision; the skeleton gate then opens again as `lanes:skeleton@2`, and a revised batch's gate opens once it settles. | Live on Haiku: the skeleton was sent back, re-ran as attempt 2 and added the asked-for JSDoc, `lanes:skeleton@2` opened, the other lane ran, and the run succeeded. |
| Empty "Untitled draft" cards stayed on the board. | New intent reopens your own untouched empty draft instead of making another; untouched empty drafts older than an hour are retired when the board loads. | Live: the four old cards are gone; two New intent clicks opened one draft. |

### 4. Outstanding account-gated checks

| Check | Needs | Exit it closes |
| --- | --- | --- |
| GitHub pull request open, poll, merge | Test repository and token | Milestone 5 |
| Azure DevOps pull request open, poll, merge | Project and personal access token | Milestone 5 |
| Linear and Jira comment and close | Throwaway team or project, permission to post | Slices 27, 27b, 34 live |
| Two members sign in, co-edit, discuss | Two WorkOS accounts | Milestone 3 |

## Part 2: alignment with the sample's *Using the platform* section

Marks: **Aligned** (same behavior and labels), **Partial** (present, narrower or different), **Gap** (not built), **Deviation** (deliberately different; reason given), **N/A** (AWS deployment feature with no counterpart here).

### Spaces and Settings (`projects/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| New Space wizard: name, code host, repository, optional tracker | Tenant admin creates a space by name in Tenant settings > Spaces; repository and tracker are bound afterwards in Space settings | Partial |
| Space roles Owner and Member; several Owners; old Admins become Owners | Slice 40: Owner and Member; several Owners; Admins became Owners on migration; the last active Owner cannot be demoted or removed. Members tab now changes access and removes members | Aligned |
| Platform admin sees Workflows and Admin | Tenant admins see Tenant settings and the Composer; operators see Tenants | Deviation (tenancy, ADR 0010) |
| Members tab: add, remove, set access; removal revokes live tokens within 10 minutes | Invite by email, role change; live tokens last 10 minutes | Aligned |
| Business roles (Product Owner ... Delivery Manager), SSO-inherited roles with Exclude and Restore | Slice 40: the nine roles, several per member, chips for everyone, Owners edit; cleared on removal; grant nothing. SSO-inherited roles are not built (no enterprise SSO mapping yet) | Partial |
| Settings: any member views, Owner edits | Same (slice 40) | Aligned |
| General: Space Name; Runtime badge with pinned workflow | Name and description; Workflow choice (baseline, latest, pinned) | Aligned (choice is richer) |
| Park release 0 to 900 s, default 300 | Same | Aligned |
| Max parallel units, 0 = unbounded | 1 to 32 | Partial: no unbounded value |
| PR strategy: Platform default, Intent PR, PR per unit | Intent PR or PR per unit; no inherited default | Partial |
| Agent: space credentials; personal over space over platform | Personal, space, tenant, environment | Aligned (tenant level added) |
| Recommended CLI; user picks the CLI per intent in Compose | Slice 39: Space settings > Agent sets the Recommended CLI; Compose marks it and the person chooses; Auto-start and CLI starts use it | Aligned |
| Model override per CLI | Slice 39: one override per CLI, else the tenant default for the CLI, else the built-in one; a space's old single model became its CLI's override | Aligned |
| Environment: published toolchain with revision, digest, tools; compatibility warnings; Assign Environment | Pick a published toolchain; deployment environments listed for stages | Partial: no revision or digest panel, no compatibility warnings |
| Source Control: several repositories, base branch per repository at intent creation | Slice 42: Source Control lists every repository with Verify and Remove, and adds or rebinds one by name; each intent opens a branch in every repository, commits each, and delivers a pull request per repository that changed; the merge watch checks each on its own base | Aligned |
| Rebind and verify | Rebind and verify, Verify, Last verified | Aligned |
| Trackers: GitHub Issues, GitLab Issues, several Jira projects | Slice 43: Linear and Jira linked at once, Jira with several projects; GitHub and GitLab Issues not built | Partial (Linear is an extension) |
| Settings snapshot on each intent | Same (visible on Audit) | Aligned |
| Delete an intent (not running); deep delete a space | Slice 38: Owners and Admins delete an intent from the run header (every run of it, its artifacts, graph, discussions, notifications and engine runs; a waiting run is cancelled first, a run in progress refused); an Owner deletes a space from General after typing its name (its intents, drafts, members, bindings, keys, memory and knowledge). Branches already pushed stay; the default space stays | Aligned |

### Creating Intents (`creating-intents/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| New Intent (title, prompt) creates a DRAFT, then Compose | Same | Aligned |
| Branch `aidlc/<slug>`, suffix on collision | `aidlc/<slug>-<run suffix>` | Aligned |
| Import from tracker panel inside New Intent; Files from the source issue; Retry import | Slice 44: Compose offers Import from tracker (a page with a tab per source) that fills the draft's text, tracker and small text files; a source badge links the issue; Files from the source issue shows each file's result with Retry import for the missing ones. Intake's Accept stays | Aligned |
| Jira finder: type groups, state filter, parent, Children, Linked items | Search by text; check type and children support | Open |
| AI-DLC version picker; Autonomous construction checkbox | Version chosen per space; autonomy chosen at the walking-skeleton gate | Partial |
| Base branch per repository; repository directories (sparse checkout) | Slice 41: Compose chooses the base branch from the repository's branches, and repository directories (one per line; no globs, absolute paths or ./); the checkout holds only them and only changes inside them are committed; lanes and restarts keep both. Set in Compose (per repository since slice 42) rather than New intent | Partial |
| Compose is collaborative, shows others editing | Yjs draft with presence labels | Aligned |
| Attach files: 50 files, 5 MB each, 25 MB total; PDF, DOCX, XLSX extracted | Slice 45: the same limits, counted on the uploaded file; text files kept, PDF, Word (.docx) and Excel (.xlsx) extracted to text (`<file>.txt`, sheets as CSV), other binaries refused with the reason; the text is stored once per space and drafts and runs carry a reference; Jira imports use the same rules | Aligned |
| Agent CLI chosen per intent, with reasons for unavailable CLIs | Slice 39: Compose lists each CLI with the model it would run; unavailable ones say why (turned off in Tenant settings, or no key for its provider); Start needs a choice; a restart keeps the run's CLI | Aligned |
| Scope: Predefined and Compose with AI; stage grid with reset to scope | Same | Aligned |
| Lifecycle DRAFT, RUNNING, WAITING, SUCCEEDED, FAILED, CANCELLED | Same | Aligned |
| Export beside Discuss in the header | Export in the run header | Aligned |
| Space intent list with live status and sorting; dashboard of spaces | Work board by status; Overview page | Partial: check sorting and the cross-space dashboard |

### Exporting a Workspace (`exporting-workspaces/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| Harnesses Claude, Codex, Kiro CLI, Kiro IDE, OpenCode | Same | Aligned |
| State exported: running = last checkpoint, waiting, terminal | Same | Aligned |
| ZIP contents incl. manifest with SHA-256, no source or credentials | Same | Aligned |
| Handoff warning, then Download workspace; setup dialog with clone commands | Create download link, then a link; the panel states what is left out; no setup dialog | Partial |
| 15-minute link | Same | Aligned |
| Fork-release distribution warnings | Not built (forks export their blocks) | Partial |

### Recovering an Intent (`recovering-intents/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| Export to preserve work without a working key | Same | Aligned |
| Check the intent's credential source; rotate at that scope | Settings show which level a run would use; the run resolves at each stage | Partial: the run does not pin a binding |
| Retry a failed stage on the same intent | Retry stage | Aligned |
| Repair execution for parallel sections | Repair execution | Aligned |
| Named failure codes (resume_no_session, unit_not_found ...) | Different messages | Partial |

### Observing Intents (`intent-observability/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| Pipeline bar with phase chips; Workbench, Graph, Observability, Audit | One tab bar: Progress, Lanes, Outputs, Changes, Discussion, Graph, Cost & time, Audit | Deviation (slice 19b, at the user's request) |
| Activity rail: Agent (Follow run), Timeline, Discuss | Streamed output, timeline and Discussion as tabs | Partial: no Follow run |
| Work products by phase with provenance; superseded dimmed | Outputs by phase; retired versions on the earlier run | Aligned |
| Derived items with graph popovers | Graph view | Partial |
| HTML artifacts with Rendered / Source toggle in a sandboxed frame | Slice 46: wireframes, user flows and mockups (and any page starting `<!doctype html>`/`<html>`) open Rendered in a frame sandboxed to scripts only (opaque origin: no access to the app, its cookies, or the parent) with a policy that blocks fetch, forms and navigation; Source shows the markup; the list marks them HTML; export saves them as `.html` | Aligned |
| Observability: Initial prompt; usage and cost; Diagram, Graph, List views | Cost & time with Gantt and sensor matrix | Partial |
| Stage drill-down: state, attempts, CLI and model, durations, sensors, cost, Restart from this stage | Spread over Progress, Cost & time and Audit; Restart from this stage | Partial |
| Lane board | Lanes tab | Aligned |
| Graph layers (Artifacts; Items, Units and Code) | One graph of products and relations | Partial |
| Audit page | Audit tab | Aligned |
| Prices from the AWS Price List; unpriced shown as unavailable | CLI-reported cost; unpriced calls marked | Deviation (no Bedrock) |
| Space-level usage and cost | Check the Overview page | Open |
| Gates: questions, stage reviews, engine lane gates | Same; skeleton and batch gates offer request changes with feedback (slice 37) | Aligned |
| Course-correct note on any gate answer; Revise answer; Restart from this stage; Retry; Cancel run | Revise answer, Restart with guidance, Retry stage, Cancel; check the note on every gate answer | Partial |

### Managing Workflows (`workflows/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| Platform admin edits; everyone reads | Tenant admin edits (per tenant); members read the pinned composition | Deviation (tenancy) |
| Block library tabs by type; SYSTEM read only with lock | Tabs for stage, agent, scope, rule, sensor, artifact, knowledge, skill, template; lock and fork badge | Aligned |
| Fork a SYSTEM block; it shadows the id | Same, per tenant | Aligned |
| Create a block from scratch; full stage editor | Slice 49: the Library creates a block of any type from scratch (kebab-case id, not one SYSTEM or the tenant has) from a starting body valid for its type; it is the tenant's own (no SYSTEM block behind it) and places like any stage. A stage the tenant owns opens in a stage editor: name, phase, execution and condition, lead and support agents, produces, consumes (required or not), required stages, scopes, sensors, reviewer (what it reviews, max iterations), summary confirmation, human validation, and the prompt; other front matter keys are kept, and the raw source stays editable. Human validation off skips the stage's approval gate even when its scope has stage approval on (engine, slice 49) | Aligned |
| Workflow list: Start blank, Fork an existing workflow, kebab-case ids, delete | Slice 48: the Composer lists the tenant's workflows with SYSTEM `aidlc-v2`, each with its latest version and origin (forked from, started blank). New workflow: a kebab-case id (3 to 60 characters, not SYSTEM's) and Start blank (the default phase skeleton, the SYSTEM scopes, no stages) or Fork any visible workflow's latest version (its phases, placements, scopes and rules). Every save is a new immutable version. Delete hides the workflow and keeps its versions for the runs that pinned them, never touches blocks, refuses while a space follows it, and its id is not reused. A space follows the latest version of any of its tenant's workflows, or pins any version | Aligned |
| Composer phase lanes: add, rename, reorder, remove phases | Slice 50: lanes add a phase (kebab-case id, optional name), rename, move earlier or later, and remove an empty phase; Apply the default phase skeleton adds the missing default phases in order. Names and order are stored with the version; a fork copies them; run views name phase chips from the run's version, and Outputs lists stages in added phases | Aligned |
| Palette, scope membership, "No scope — never runs" | Same | Aligned |
| Scope graph and insights incl. per-stage autonomy profile | Slice 50: an Autonomy profile card for the chosen scope lists each stage it runs as person-gated (stage approval and summary confirmation, from the scope's flags and the stage's human validation and summary confirmation), agent-reviewed (a reviewer) or autonomous, with its sensors, a roll-up count, and whether plan approval is on | Aligned |
| Immutable versions; intents pin; next intent gets latest | Immutable versions; the space chooses baseline, latest or pinned | Aligned |
| Re-seed SYSTEM from a new upstream ref | Vendored pin; re-import | Partial |

### Platform Settings (`platform-settings/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| Admin page for platform admins | Tenant settings for tenant admins; Operator > Tenants | Deviation (tenancy) |
| Deployment strip | Not built | Gap |
| Users: grant or revoke admin; self-demotion blocked | Keep at least one tenant admin | Aligned |
| Platform credentials | Tenant keys | Aligned |
| Agent CLIs toggled platform-wide; at least one stays on | Offered CLIs per tenant; check the at-least-one rule | Aligned |
| Default Models per CLI, read live from the provider | Slice 39: Tenant settings > Agents sets a default model per CLI, typed by hand (not read live from the provider) | Partial |
| Graph Enrichment switch | Not built | Gap |
| Sandboxing policy editor | Fixed Docker sandbox and per-CLI egress | Deviation |
| Environments: compose, build, scan, publish toolchains | Publish an image id | Partial |
| Source Control: OAuth apps, CodeCommit; default PR strategy | Tenant tokens for GitHub and Azure DevOps; no default strategy | Partial |
| Trackers: Jira OAuth, GitHub and GitLab Issues status, migration | Tenant keys for Linear and Jira | Partial |

### Bedrock IAM, Bedrock gateway (`bedrock-iam/`, `bedrock-gateway/`)

N/A: this tree calls model APIs directly with stored keys (ADR 0001 substitutions). Revisit only if Bedrock becomes a target.

### Agent sandboxing (`agent-sandboxing/`)

Deviation: every stage always runs in a Docker sandbox with a per-CLI egress allow list; there is no admin policy editor or per-intent policy snapshot. Gap if the editor is wanted.

### Discussions (`discussions/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| Threads on questions, artifacts, items, the intent | Intent, work product, stage, question | Aligned |
| Discuss list with unread counts and search (3+ characters) | Same; check the minimum length | Aligned |
| Markdown, no raw HTML | Slice 47: messages render Markdown (paragraphs, headings, lists, quotes, fenced and inline code, bold, italic, strike, http(s) and mailto links, mentions) as React elements; raw HTML shows as text | Aligned |
| `@quorum` asks | Slice 47: a message starting with `@quorum` is saved first, then Quorum answers in the thread from the intent, the work product the thread is on and the other current work products, with the space's Claude model on the worker. Asks in a thread are answered one at a time; one that cannot start within about 2.5 minutes fails as busy. A failed ask shows why and has Retry, which keeps the message and request id. Quorum never answers a gate or resumes a run | Aligned |
| `@` mentions with in-app notification | Same | Aligned |
| Unread clears when the newest message is seen; New divider | Slice 47: unread clears only once the end of the thread is on screen in a visible tab, up to the newest message rendered; the thread opens at a New divider | Aligned |
| Resolve with summary and accepted message; reopen | Slice 47: Resolve takes a resolution summary and an optional accepted message, shown above the thread with the resolver's name; Reopen clears both. Resolve, reopen, redact and Quorum asks are audited (Audit tab, Discussion category). Redacted messages read "[redacted by name]" | Aligned |
| Redact by Owner and Admin, "[redacted by name]" | Owners redact (the sample's Admin is an Owner here) | Aligned |
| Non-members 403 everywhere | 404 to non-members | Aligned |

### Notification events (`notification-events/`)

N/A as EventBridge. This tree has in-app notifications (slice 20) instead. An outbound webhook carrying `gate.pending`, `discussion.message` and `discussion.resolved` would be the counterpart: Gap if wanted.

### Real-time Collaboration (`real-time-collaboration/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| Per-intent WebSocket channel; HMAC scope token, 10 minutes | Same | Aligned |
| Yjs documents | Drafts | Aligned |
| Presence with coloured cursor and name | Coloured name labels per field in Compose | Partial |

### Git and Tracker Integration (`git-integration/`)

| Sample feature | Here | Mark |
| --- | --- | --- |
| Hosts GitHub, GitLab, Bitbucket, CodeCommit | GitHub, Azure DevOps, local | Deviation (ADR 0003) |
| OAuth connect per user; GitHub App | Tokens stored per space or tenant | Deviation |
| Engine owns git; `aidlc/` branch; per-unit branches; Conventional Commits per stage | Same | Aligned |
| Branch cleanup after a run | Not built | Gap |
| Trackers: Add GitHub Issues / GitLab Issues / Jira project; several bindings with tabs | Slice 43: Linear and several Jira projects, one Intake tab each; no GitHub or GitLab Issues | Partial |
| Delivery comments; close on merge (not Jira) | Same; Linear moves to completed | Aligned |
| Intent PR; PR per unit with one unit promoted at a time; Address feedback | Both strategies; no promotion order or Address feedback | Partial |
| Unit PR closed unmerged halts with retry, skip, abort | Check | Open |
| Final delivery per repository; Check delivery; Retry delivery | Review board; Check delivery; Retry delivery | Aligned |

### Customer MCP servers behind the Gateway (`customer-mcp-servers/`)

N/A as AgentCore. Space and platform custom MCP servers (Space Settings > Agent > MCP Servers) are not built here: Gap.

### This tree's extensions (not in the sample)

Work board with automation toggles, Review board, Intake page, Notifications page, Linear, Azure DevOps, tenants with operators, and lane gates surfaced on a Lanes tab. Keep them; note them as extensions in the parity PRD.

## Part 3: gaps to feed the parity work

Ordered by how often a person meets them:

1. ~~Agent CLI chosen per intent in Compose, with a space Recommended CLI and model override per CLI.~~ Done in slice 39.
2. ~~Owner and Member roles with several Owners (fold Admin into Owner), and business roles.~~ Done in slice 40, except roles inherited from enterprise SSO.
3. ~~Delete an intent and a space.~~ Done in slice 38.
4. ~~Several repositories per space, base branch per repository at intent creation, sparse checkout.~~ Done in slices 41 and 42. Construction lanes across several repositories are built but not yet proved live.
5. ~~Import from tracker inside New Intent, with Retry import; several tracker bindings.~~ Done in slices 43 and 44, except GitHub and GitLab Issues as trackers. Not yet run against a real Linear or Jira workspace.
6. ~~Attachments at the sample's limits and formats.~~ Done in slice 45. Scanned PDFs (no text layer) are refused rather than read by OCR.
7. ~~HTML artifacts (Rendered / Source).~~ Done in slice 46.
8. ~~Discussions: resolution summary and accepted message, unread on scroll, `@quorum`.~~ Done in slice 47. Unread between two signed-in members is still checked by unit tests only.
9. ~~Workflows: create blank or forked workflows, create blocks from scratch, edit phases, autonomy profile.~~ Done in slices 48 to 50. Skipping a stage's approval with human validation off is built in the engine but not yet proved by a live run.
10. Observability: Initial prompt, Diagram / Graph / List views, stage drill-down, space-level cost.
11. PR per unit promotion and Address feedback; branch cleanup.
12. Platform: deployment strip, default PR strategy, Graph Enrichment, default models read live.

Open items marked **Open** above should be checked in the code before they are scheduled. The 2026-11-27 run settled the block library tabs (Aligned), the export flow (Partial) and the batch gate (Partial; Aligned after slice 37).
