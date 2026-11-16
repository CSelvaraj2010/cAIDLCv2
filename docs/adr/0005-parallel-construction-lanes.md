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
