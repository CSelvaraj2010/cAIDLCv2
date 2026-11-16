# Product requirements

cAIDLCv2 is a multi-user runner of AI-DLC intents. The members of a Space open runs, follow them together, and answer their questions. The words in this document are the words in `CONTEXT.md`. That file stays the language glossary. Slice status lives in `docs/features.md` and `docs/progress.md`.

## Who it is for

A Member opens an Intent in a Space, and the Space's members follow it until the Execution reaches a terminal state. Any member can read what the methodology asked for, what each stage recorded, and which question is waiting. A member with the right Role answers it.

## What a run must keep

- The Intent, from the moment it is opened until it reaches a terminal state. This loop has no draft Intent, so a start opens the Execution at `RUNNING`. The terminal states are `SUCCEEDED`, `FAILED`, and `CANCELLED`.
- The Session, the append-only transcript of that Intent. The Harness reads it. The Session does not hold the plan or the process state.
- The pinned methodology. The Catalog is the shared library of Blocks. The Execution records a Workflow pin, the owner, workflow id, and version, when the run starts. Later edits to the Catalog do not change that run.
- The Execution: status, pinned workflow, Scope, settings snapshot, stages, gates, events, outputs, sensor verdicts, metrics, construction lanes, and integration waits.
- The Space records that run reads and writes: the code knowledge base, domain knowledge, and memory. The Space also holds the runtime settings. Opening a run copies them onto the Execution as a settings snapshot.
- A Sandbox for each stage invocation. The Orchestrator creates it for that invocation and destroys it when the invocation finishes. The space, git credentials, and database credentials stay outside it. A model credential exists only while the stage command runs.
- The Harness inside that Sandbox. The stage command is the headless CLI. It reaches structured data only through MCP.
- A human Gate. The run parks with no worker until a member answers. The snapshotted park release then releases the stage session, and the run stays waiting. Answering resumes the same run.
- A Sensor verdict on the Execution when the Scope turns sensors on, after the stage has stored its Artifact.
- A Learning when the Scope turns the ritual on and a correction was recorded. The question is asked after the Sandbox is destroyed. With no recorded correction it asks nothing and writes nothing. Keeping the correction appends one practice line to `project.md` or `team.md`. Learnings off, and an initialization stage, ask nothing and write nothing. `org.md` is not a destination.
- Members and Roles on each Space. Only a member opens that Space's intents, documents, and discussions. Owner and Admin edit settings and redact discussion messages.
- Real-time collaboration on the same records. Members see stage progress, gates, and agent output as they happen, see Presence on the surfaces they share, and co-edit an intent before it starts.
- Discussions on an intent, an artifact, or a question. A thread can be resolved and reopened.
- An editable Composer. A platform admin forks blocks and saves workflow versions. Each save is immutable. A run pins the version it starts on, whether its owner is `SYSTEM` or `default`.

A Scope decides which placements execute. `bugfix` is the proof scope. An Artifact is the canonical Markdown document a stage records. The Knowledge graph is the rebuildable index of that Intent. The Orchestrator advances the Execution. It schedules from that record.

## What stays out

- Bedrock AgentCore, Neptune, and DynamoDB. Postgres and Docker hold those responsibilities (`docs/adr/0001-sample-models-on-postgres.md`, `docs/adr/0002-collaboration-on-postgres.md`).

The run keeps structured records, traceability on the Execution and the Knowledge graph, a Gate every member can observe, and a Harness that is separate from the Orchestrator and the Sandbox.
