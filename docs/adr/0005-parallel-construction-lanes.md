# Parallel construction lanes

Status: accepted, 2026-11-16. It replaces two rules in `docs/adr/0001-sample-models-on-postgres.md`: that parallelism other than 1 fails the run, and that the orchestrator does not schedule from construction lanes.

Upstream AI-DLC repeats the construction stages for each unit of work: functional design, NFR requirements, NFR design, infrastructure design, and code generation. Build and test, and the CI pipeline, run once after them. Each unit has a checkpoint. The person chooses between continuing automatically and reviewing each checkpoint. A failure halts with retry, skip, or abort. The collaborative sample runs those units as parallel lanes, one agent session per lane. It has a walking-skeleton gate, an autonomy choice, batch gates, halt-and-ask on a lane failure, and one branch per unit. cAIDLCv2 records lanes today and runs units one at a time. This decision schedules them in parallel, on Postgres and Docker.

## Decision

- Parallelism. The settings snapshot's `parallelism`, 1 to 32 (the sample's "Max parallel units"), is honored. A value above 1 no longer fails the run.
- Scheduling. The orchestrator schedules construction from the lane record. A lane whose dependencies are all integrated is `READY`. Up to `parallelism` ready lanes run at once. A lane that depends on another stays `BLOCKED` until that one is integrated.
- One lane. A lane walks its unit through the per-unit construction placements in phase order, unit-major as upstream defaults. Each stage invocation still gets its own Docker sandbox, created for that invocation and destroyed when it finishes. Its stage instance id names the unit, and its MCP scope is that unit's stage.
- Walking skeleton. The first wave is the walking-skeleton unit alone. When it is integrated, a gate opens.
- Autonomy choice. That gate asks "Continue autonomously" or "Gate every batch", as the sample does. The answer records the member who gave it.
- Batches. A batch is the set of lanes started together. With "Gate every batch", a gate opens after each batch.
- Failure. A failed lane halts new starts and opens halt-and-ask: retry, skip, or abort. Lanes already running finish.
- Branches. Each lane works on its own branch, `aidlc/<intent-slug>--s<k>-unit-<slug>`, owned by the engine (`docs/adr/0003-hosted-pull-requests.md`). With `intent-pr`, an integrated lane merges into the intent branch with `--no-ff`, one at a time. With `pr-per-unit`, each lane opens its own pull request.
- After the lanes. Build and test, and the CI pipeline, run once on the intent branch after every lane is integrated or skipped.
- Records. Lane status adds `FAILED`, `SKIPPED`, and `MERGED`. `MERGED` is shown as "Integrated". Metrics record a duration per lane stage and per lane.

## Consequences

- The construction phase is no longer a flat stage list. The plan compiler marks which placements repeat per unit, from the methodology's stage definitions.
- The worker runs several sandboxes at once. Docker resource limits and the egress proxy must hold several stage networks. Model cost grows with parallelism.
- The single-worker setting (`WORKFLOW_RUN_WORKERS=1`) exists so a park release and a gate answer do not race. Fan-out must keep that guarantee for each lane.
- Spike first: how a pg-workflows run fans out, as concurrent steps in one run or as one child run per lane.
- The lane board in the workbench shows waves, each unit's state and dependencies, its branch, and the walking skeleton.

## Considered options

- Keep units sequential, with per-unit checkpoints only. Rejected. The sample runs lanes in parallel.
- Upstream swarm execution. Not now. Lanes cover the sample's behavior.

## Open

- Kiro stays out.

## Slice 32 addendum: the spike and the scheduler

Spike result: one child run per lane, on a second engine.
- A pg-workflows step holds an exclusive lock on its run's row while it runs, and a run waits on one `waitFor` at a time. Concurrent steps in one run would serialize, and lanes cannot share the parent's run.
- An event sent to a run that is not waiting for it is lost. Raising `WORKFLOW_RUN_WORKERS` for the intent queue would bring back the race between a park release and a gate answer.
- So the worker runs a second `WorkflowEngine` for lanes: its own pg-boss schema (`pgboss_v12_caidlc_lanes`), its own queue, and `CAIDLC_LANE_WORKERS` workers (default 8, at most 32). Intent runs keep one worker. Both engines share `workflow_runs`.
- A lane run never waits on a person, so its workers cannot race a gate answer.

The lane run (`intent-lane`) is the intent handler in lane mode:
- Its records go to the parent's execution. Its stage instances are `<run>:<stage>--<unit>`, and its artifacts are recorded under `<stage>--<unit>`, so lanes do not overwrite one another.
- It takes what the parent decided (the pin, the ceremony, the rule refs, and its branch) and repeats none of the parent's set-up steps.
- It never waits on a person. There are no plan, summary, approval, learning, or phase gates and no reviewer. A question takes the recommended answers.
- A failed stage ends the lane with `{ failed }`.
- The registered workflow is a wrapper with no parsed steps, so it completes when the handler returns.

The parent schedules lanes. Runs pinned at engine version 10 or later know their per-unit stages (`for_each: unit-of-work`) from the stage blocks.
- At the first per-unit stage, if earlier stages declared units, the parent records the lanes and loops.
- `lanes:start#k` unblocks lanes whose dependencies have merged. It starts up to `parallelism` lanes: the first wave is the walking skeleton alone, and nothing starts after a failure. Each wave branches from the intent branch as integrated so far.
- `lanes:wait#k` is a pg-workflows poll every 30 seconds, which parks the parent and frees the intent worker.
- `lanes:settle#k` integrates each finished lane into the intent branch with `--no-ff`, one at a time, or records it as failed. A conflict fails the lane and leaves the intent branch as it was. Lane delivery notes join the parent's, so delivery runs once after the lanes.
- Build and test, and the CI pipeline, then run once on the intent branch.
- Until slice 33 adds halt-and-ask, a failed lane fails the run once the running lanes finish.
- Cancelling a run with running lanes cancels them too.

Other changes:
- `assertHonoredSettings` no longer refuses parallelism above 1.
- `ENGINE_VERSION` is 10. `RESUMABLE_ENGINE_VERSION` stays 9, because version 10 adds steps only for runs pinned at 10.
- Found in the live check and fixed:
  - `depends: none` reads as no dependencies, and the stage prompt now says to leave the line out.
  - A lane stage's duration and usage metrics name its unit (`duration:code-generation--greet-module`).
  - The end-of-run `record-lanes` step no longer re-records lanes that ran, which had reset their status, branch, and wave.
- Live check (Haiku, parallelism 2, a feature intent trimmed to workspace-scaffold, units-generation, and code-generation):
  - Units-generation declared two units.
  - The walking skeleton `farewell-module` ran alone in wave 1, committed `src/farewell.ts` on `…--s1-unit-farewell-module`, and integrated.
  - `greet-module` then ran in wave 2 from the integrated intent branch and integrated `src/greet.ts`.
  - The intent branch holds both files through two `--no-ff` merge commits. Delivery recorded two units, and the run reached its human gate.

## Slice 33 addendum: lane gates, the lane board, and Repair execution

Each scheduling round first reads the lane state (`lanes:state#k`). It then opens at most one gate before starting more lanes:
- **Walking skeleton** (`lanes:skeleton`): once the skeleton is integrated and lanes still wait. The choices are "Continue autonomously", "Gate every batch", or "Abort". The answer records the member who gave it (`by` on the answer and on `pause-answered`). Free text from the CLI continues autonomously.
- **Batch** (`lanes:batch@<wave>`): under "Gate every batch", after each wave settles while lanes still wait. The choices are approve or abort. A gated batch starts together, and the next waits for it.
- **Halt** (`lanes:halt@<n>`): when a lane has failed and none is running. New starts stop while running lanes finish.
  - Retry sets the failed lanes READY. A retried lane runs again as the next attempt of its stage instances, on a new branch from the integrated intent branch.
  - Skip skips the failed lanes and every lane that depends on them, directly or not.
  - Abort fails the run.
  - Free text retries, since skipping drops work and must be chosen.

Supporting changes:
- **Engine:** the gates replay from their cached answers, so a resumed run takes the same path. The halt lists each lane's latest failure.
- **Lane board:** the run's Lanes tab, shown when it had lanes, has one column per wave, the walking skeleton first, then the lanes not started. Each lane shows its state ("Integrated" for MERGED), dependencies, branch, and failure. The header shows the autonomy choice and who made it, and the parallelism.
- **Repair execution:** `POST /intents/:id/repair` and a button on the lane board. A lane whose run no longer exists is marked failed, so the run halts and asks. A parent parked on its lane poll is woken to settle finished lanes now.
- Found in the live check and fixed:
  - A retried lane carries its attempt number, so its stages count as later attempts and their metrics add up instead of clashing ("started twice").
  - Lane planning skips the empty delivery notes a parked replay holds.
- Live check (Haiku, parallelism 2, three units: `base-module`, then `alpha-module` and `beta-module`, which both depend on it and both rewrite README.md's first line):
  - The skeleton `base-module` integrated in wave 1, and the skeleton gate was answered "Gate every batch" by a named member.
  - `alpha` and `beta` ran in parallel in wave 2. `alpha` integrated, `beta` conflicted and failed, and the run halted at `lanes:halt@1`.
  - Retry set `beta` READY. The batch gate `lanes:batch@2` opened, and once approved `beta` ran again in wave 3 from the integrated branch and integrated.
  - The intent branch holds `src/base.ts`, `src/alpha.ts`, `src/beta.ts`, and README `# app (beta)` through three `--no-ff` merges.
  - Metrics recorded a duration per lane stage, and `beta`'s sums both attempts. The run reached final approval and completed.
  - The Lanes tab showed the waves, the skeleton, the integrated lanes, the choice and who made it, and Repair execution.
