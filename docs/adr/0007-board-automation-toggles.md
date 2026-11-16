# Auto-start and auto-approve toggles

Status: accepted, 2026-11-16.

Mastra Factory puts two toggles on its work board. "Auto-start runs" starts eligible runs from new work, and when it is off a run waits on its card. "Auto-approve plans" answers plan approval requests and does not approve stage transitions. Both are off by default. The collaborative AI-DLC sample has neither. cAIDLCv2 adds both to its Work board, as an addition on top of the sample's features.

## Decision

- Where. Both toggles sit in the header of a Space's Work board and on the General tab of Space Settings. Only an Owner or Admin changes them. Both are off by default.
- Auto-start runs. When it is on, a new intent starts as soon as it is created, from New Intent or from an accepted Intake issue. It uses the Space's default scope, CLI, depth, and test strategy, and it skips the wait on the Draft card. When it is off, a new intent stays a Draft until a member starts it from Compose. The toggle does not accept Intake issues. A member still accepts each one.
- Auto-approve plans. When it is on, the engine answers the plan approval gate with approve. It answers nothing else: stage reviews, questions, summary confirmation, phase-boundary gates, walking skeleton, batch, and halt-and-ask gates still wait for a member.
- Snapshot. Both values are runtime settings. An intent copies them into its settings snapshot when it is created. A later change to the Space leaves that intent as it was.
- Record. An auto-approved plan records `PLAN_APPROVAL_SKIPPED` on the execution, naming the toggle and the member who last set it. An auto-started intent records that it was started by the toggle. The session shows both in the Timeline.

## Consequences

- Upstream AI-DLC says only the person can turn plan approval off. The toggle keeps that rule: a named Owner or Admin turns it on, and the event names them.
- Runtime settings in `CONTEXT.md` gain the two values when the slice lands.
- A card for an auto-started intent never shows "Review & start". A card for an auto-approved plan never shows "needs your approval" for that gate.

## Considered options

- Leave both out, to stay with the sample. Rejected. The Work board follows Mastra Factory, and the toggles are part of it.
- Let Auto-approve plans answer stage gates too. Rejected. Mastra's toggle does not, and upstream has a separate autonomy choice for construction.
- Let Auto-start runs accept Intake issues by itself. Not now. A member decides what becomes an intent.
