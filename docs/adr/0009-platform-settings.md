# Platform settings

Status: accepted, 2026-11-24 (slice 31). Narrowed by `docs/adr/0010-tenants.md`: everything here now belongs to a tenant.

The collaborative AI-DLC sample has an Admin page with five tabs: Users, Agents, Environments, Source Control, and Trackers. cAIDLCv2 listed those tabs under Platform settings and left them empty until this slice. A platform admin (`docs/adr/0002-collaboration-on-postgres.md`) now edits them. They apply to every space. A space's own settings choose within them.

## Decision

- Users. The page lists everyone who has signed in, with their spaces and roles, and who is a platform admin. A platform admin grants or removes platform admin, and the platform always keeps at least one. Space roles stay in each space's Members tab.
- Agents. The platform offers a set of CLIs and, optionally, a list of models. An empty list allows any model id. Space settings > Agent shows only what is offered, and the server refuses anything else. A start is refused with 409 while a space's CLI or model is not offered, so withdrawing one never runs a stage on something the platform turned off. The tab lists every space's CLI and model and flags any that are not offered. A fresh platform offers claude, codex, and opencode. Kiro stays out.
- Environments are published toolchain images. The built-in `standard` image is `caidlc-stage:local`. A platform admin publishes others by id, name, image reference, and description, and picks the default. A space picks one in Space settings > Environment. The worker puts the space's toolchain in the run input, but only from the platform's published list, never from a request. The engine provisions every stage of that run in the image and records `toolchain-chosen`. A run keeps its image. Withdrawing a toolchain moves its spaces to the default. An image should be built FROM `caidlc-stage:local` so the CLIs and stage scripts are there.
- Source Control and Trackers. Each tab lists every space's binding (repository, or tracker teams and project) and holds the platform-level keys: GitHub and Azure DevOps on Source Control, Linear and Jira on Trackers. Anthropic and OpenAI keys are on Agents.
- Platform keys. The credential store gains the `platform` level under one owner id. A run resolves keys in this order: the starting member's key, then the space's, then the platform's stored key, then the worker's environment. Space settings shows which one applies. Values stay encrypted, only the last four characters are shown, and no key reaches a stage.
- Every write is a server action that checks for a platform admin. The settings are one `platform_settings` row, and missing or malformed values fall back to the defaults.

## Considered options

- Keeping platform keys in the worker's environment only. Rejected. The sample edits them in the browser, and a restart should not be needed to rotate a key. The environment still works as the last fallback.
- Letting a start name its own image. Rejected. An image is code that runs with the stage's access, so only the platform's published list names one.
