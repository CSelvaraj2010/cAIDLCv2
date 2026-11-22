# cAIDLCv2

A multi-user platform for running AI-DLC intents. It keeps the sample's record responsibilities and its real-time collaboration, on Postgres and Docker.

## Language

### Run

**Intent**:
One requested piece of work, from the moment it is opened until it reaches a terminal state.
_Avoid_: Task, job, session

**Session**:
The append-only transcript of one intent. The harness reads it. It does not hold the plan or the process state.
_Avoid_: Execution, conversation store

**Execution**:
The operational record of one intent run: status, pinned workflow, scope, settings snapshot, stages, gates, events, outputs, sensor verdicts, metrics, construction lanes, and integration waits.
_Avoid_: Workflow run, session

**Construction lane**:
One unit of work on an execution, walked through the per-unit construction stages on its own branch. A unit whose dependencies are integrated is ready. A unit that depends on another unit is blocked until that one is integrated. The orchestrator schedules construction from lanes, up to the snapshot's parallelism at once. Today it only records them.
_Avoid_: Stage, parallel session

**Walking skeleton**:
The first unit a run builds, alone, before any other lane starts. A gate opens when it is integrated and asks whether later batches continue autonomously or are gated.
_Avoid_: Prototype, first stage

**Batch**:
The lanes started together. With batches gated, a gate opens after each one.
_Avoid_: Wave of stages, sprint

**Integration wait**:
An open pull request or tracker key on an execution. It has no next check. The orchestrator does not schedule from it.
_Avoid_: Human gate, construction lane

**Execution metric**:
A duration in milliseconds collected when a stage finishes, and the total of those durations on the run. The orchestrator does not schedule from it.
_Avoid_: Success metric, sensor verdict, token count

**Space**:
The durable home of a team's intents and the records they share: the code knowledge base, memory, and domain knowledge. It also holds the runtime settings a new run copies and the members who can open it.
_Avoid_: Sandbox

**Member**:
A person with a role on a space. Only a member can open that space's intents, documents, and discussions.
_Avoid_: Scope membership, user, operator

**Role**:
What a member may do on a space: Owner, Admin, or Member. Owner and Admin edit settings and redact discussion messages. Member edits and posts. Platform admin is a separate role for the catalog and the platform settings.
_Avoid_: Permission, group

**Presence**:
Who else is viewing or editing the same intent surface right now.
_Avoid_: Membership, session

**Discussion**:
A thread a member opens on an intent, an artifact, or a question. It can be resolved and reopened. It is not an artifact and the orchestrator does not schedule from it.
_Avoid_: Stage diary, session, comment

**Runtime settings**:
The CLI, model, park release, parallelism, and pull-request strategy a space holds for runs that open after a change, with the Work board's Auto-start runs and Auto-approve plans toggles and the default scope an auto-started intent runs (ADR 0007). Both toggles are off by default, and only an Owner or Admin changes them.
_Avoid_: Model credential, sandbox policy

**Settings snapshot**:
The copy of a space's runtime settings on one execution. A later change to the space leaves that run as it was. The stage command uses that copy's model. After the park release, the stage session is released and the run stays waiting. A CLI or pull-request strategy this loop cannot run fails the run. Parallelism above 1 also fails the run today; parallel lanes are aimed at.
_Avoid_: Live space

**Code knowledge base**:
The nine documents reverse engineering records for one repository in a space. Every intent in that space reads the same documents. A later publish replaces the set.
_Avoid_: Knowledge graph, intent artifact, sandbox

**Repository**:
The named source tree a code knowledge base describes.
_Avoid_: Git remote, sandbox

**Domain knowledge**:
Free-form markdown that belongs to a space. It starts empty. Every intent in the space reads the same documents.
_Avoid_: Knowledge graph, code knowledge base, stage diary, methodology file

**Memory**:
The three practice files a space shares, loaded as org.md, then team.md, then project.md. org.md starts as the framework default. team.md and project.md start as empty practice files. Every intent in the space reads the same files. A run also stores the pinned template blocks on that space. The first body stored for a template id stays.
_Avoid_: Domain knowledge, stage diary, learning ritual

**Stage diary**:
The notes one stage keeps for its intent. A later stage of that intent can read it. Another intent cannot.
_Avoid_: Memory, intent artifact

**Learning**:
A correction the person stated, kept as one practice line in project.md or team.md. The scope turns the ritual on or off. Off asks nothing and writes nothing. On asks only about a recorded correction, after the sandbox is destroyed. An initialization stage does not ask. A line org.md already states under the same heading is not written again.
_Avoid_: Stage diary, sensor install, org rule

**Scope**:
The intent's depth selection. It decides which placements execute. `bugfix` is the proof scope.
_Avoid_: Phase, workflow

**Gate**:
A suspended question that parks the run until a member answers. Plan approval, summary confirmation, stage approval, the learnings question, and the end human gate are separate pauses. Answering one resumes that same run. Summary confirmation parks after that stage's sandbox is destroyed. The snapshotted park release applies to the end human gate: it releases the stage session, and the run stays waiting.
_Avoid_: Approval ticket, callback

### Methodology

**Catalog**:
The shared methodology library. One catalog, many executions, each pointing at a frozen workflow version.
_Avoid_: Plan copy, session files

**Block**:
One versioned methodology definition. The nine types are stage, agent, scope, rule, sensor, artifact, knowledge, skill, and template. Agent, sensor, knowledge, skill, and template bodies are the pinned files. A rule block is one layer of the methodology chain. An artifact block is one name the stage graph produces.
_Avoid_: Intent artifact, space memory, prompt

**Workflow**:
One executable composition of phases, stage placements, scope refs, and rule refs.
_Avoid_: pg-workflows run, orchestrator

**Workflow pin**:
The owner, workflow id, and version number an execution records when it starts. Later edits to the catalog do not change that run.
_Avoid_: Commit hash on the session, body copy

**Composer**:
The editor of a workflow: its phases, placements, scope membership, rule refs, and block library. A platform admin moves placements between phases, sets EXECUTE or SKIP per scope, and forks blocks. Each save writes a new immutable workflow version. SYSTEM blocks stay read-only. Opening a block reads that body from the catalog, including a stored template.
_Avoid_: Orchestrator, harness

**Fork**:
A `default`-owner copy of a SYSTEM block with the same type and id. A workflow saved with a fork resolves the fork instead of the SYSTEM block. The SYSTEM block does not change.
_Avoid_: Copy, override, branch

**Placement**:
A stage's position in a workflow and its membership in each scope: `EXECUTE` or `SKIP`.
_Avoid_: Stage row

**Stage**:
One concrete invocation of a placement whose membership is `EXECUTE`. A `SKIP` placement is not a stage.
_Avoid_: Phase, shell command

### Parts that do the work

**Orchestrator**:
The durable driver of an execution. It advances stages, parks at a gate with no worker, and resumes from the answer.
_Avoid_: Agent runtime, harness

**Sandbox**:
The agent runtime for one stage invocation. It is created for that invocation and destroyed when the invocation finishes. The space stays outside it. Git and database credentials stay outside it. A model credential exists only while its stage command runs. That command calls the model and prints a short stage summary. Durable documents go through MCP.
_Avoid_: Bedrock AgentCore, harness, orchestrator

**Harness**:
The headless coding CLI that performs a stage inside a sandbox. It reaches structured data only through its tools. This loop runs a snapshot of claude, codex, or opencode. A snapshot of kiro fails the run.
_Avoid_: Orchestrator, sandbox, catalog

**Artifact**:
A canonical Markdown document produced by a stage. The document is the source of truth for what that stage recorded.
_Avoid_: Execution output, transcript event

**Sensor**:
A deterministic check the orchestrator runs after a stage stores its artifact, when the scope turns sensors on. The verdict is recorded on the execution. When a stored template applies to that output, required-sections requires that template's H2 headings. An advisory miss, and a check that cannot run, leave the stage succeeded. A failed blocking check fails the stage after every verdict for that stage is recorded.
_Avoid_: Knowledge graph edge, harness command

**Knowledge graph**:
The rebuildable index of one intent: its sections, typed items, and the relationships between them. The orchestrator does not schedule from it.
_Avoid_: Execution record, catalog, transcript

**MCP**:
The tools a harness uses to read and write one intent's documents and the knowledge graph built from them. Provenance comes from the stage that is running.
_Avoid_: Orchestrator, sandbox

**Typed item**:
A requirement, story, persona, component, decision, contract, or story-map entry derived from an artifact.
_Avoid_: Section, execution output
