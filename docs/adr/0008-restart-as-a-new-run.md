# Restart from a stage as a new run

Status: accepted, 2026-11-22.

Slice 21 adds steering: "Restart from this stage", course correction, revising a past answer, and reshaping the stages still to run. The spike asked whether a pg-workflows run can be rewound in place. It can only be done awkwardly. A run replays one function and caches every step by id, so running a stage a second time needs a new suffix on every step id and every gate id. `execution_questions` is keyed by stage, revision and round, so a second pass would collide with the first. An in-place rewind also works only while the run is still alive, not after it completed, failed or was cancelled.

## Decision

A restart is a new run of the same intent.

- **What starts.** The new run reuses the earlier run's intent text, scope, depth, test strategy and attachments. It copies the space's current runtime settings, as any new run does, and records `restartOf`: the earlier run, the stage it restarts from, and the guidance.
- **When.** A run can be restarted from any stage it reached, as long as it is not mid-stage. If it is waiting at a gate, the restart cancels it first. A completed, failed or cancelled run can also be restarted.
- **Who.** Anyone who may answer gates in the space.
- **Course correction.** Guidance is required. Every stage of the new run receives it in its prompt, under "Course correction".
- **Earlier stages are carried.** Stages before the restart stage are not run again. Each is marked done with a `stage-carried` event naming the run it came from. Their artifacts stay current, and their delivery notes and answered questions carry over.
- **Later results are invalidated.** The restart stage and every stage after it have their current artifacts retired: they are marked superseded and leave the knowledge graph, so obsolete downstream outputs no longer count as current coverage. They stay readable as history on the earlier run.
- **Repository work is preserved.** The earlier run's branch is left as it is. The new run opens its own branch from the commit the restart stage started from on the earlier branch. With no earlier commit, it starts from the base branch.
- **Revise a past answer.** An answered question offers "Revise answer". This restarts from the stage that asked the question. The new answer replaces the old one in what carries over, and the change is recorded.
- **A new plan for approval.** A restarted run always stops at plan approval, even if its scope has no plan gate, so a person sees the new plan before any stage runs. Auto-approve plans (ADR 0007) still applies if the run's snapshot has it on.
- **Reshape.** Plan approval, on any run, can turn off stages that have not run yet; they are recorded as skipped with the reason "reshaped". The restart form offers the same choice.
- **On the board.** A run that was restarted leaves the Work board, and its restart takes its place. Both session views link to each other.

## Consequences

- No engine version change. The new paths run only when `restart` or a reshape is present, and runs parked before this slice replay exactly as before.
- A restarted intent has a run per pass. Cost per intent, the Audit tab and exports (slices 22 and 23) must sum across that chain.
- A PR the earlier run opened stays open. The new run delivers its own branch.

## Considered options

- **Rewind in place** (step and gate ids suffixed by pass). Rejected for the reasons above: re-keying questions, a suffix on every id, and no way to restart a finished run.
- **Reset the earlier branch** to the restart point and force-push. Rejected: it rewrites a branch a PR may already point at. A new branch from that commit keeps both histories.
