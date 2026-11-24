# Editable Composer and block forks

Status: accepted, 2026-11-16. It replaces the lines in `docs/adr/0001-sample-models-on-postgres.md` that table block forks and keep the `default` owner unused.

The collaborative AI-DLC sample lets a platform admin edit workflows. Its composer has horizontal phase lanes, drag-and-drop stages between lanes, a searchable block palette, and a per-scope `EXECUTE`/`SKIP` map. Chips warn "No scope — never runs". An insights panel flags cycles, orphaned artifacts, and zero-scope placements. Forks shadow `SYSTEM` blocks, which stay read-only and lock-badged. Each save writes an immutable version. cAIDLCv2 already has the two owners (`SYSTEM` and `default` in `catalogOwners`), versioned blocks, content-addressed bodies, and a read-only Composer. This decision makes it editable to mirror the sample.

## Decision

- Who edits. Only a platform admin (`docs/adr/0002-collaboration-on-postgres.md`) opens the Composer to edit. Members can read it.
- Forks. Forking a `SYSTEM` block writes a `default`-owner block with the same type and id, starting from the `SYSTEM` body. Editing the fork writes a new block version. The `SYSTEM` block never changes. A later baseline import adds new `SYSTEM` versions and leaves forks as they are.
- Workflow versions. A save writes a new immutable `default` workflow version: phases, placements, scope membership, and rule refs, with each block ref pinned to an owner and a version. A save never edits an existing version. The `SYSTEM` workflow stays the imported baseline.
- Resolution. When a `default` workflow names a block that has a fork, it resolves the fork. Otherwise it resolves the `SYSTEM` block.
- Runs. A run pins the workflow version it starts on, as it does today. A later save does not change that run. Choosing which workflow a new intent uses is a Space setting, and the default is the latest `SYSTEM` version.
- Edits. Move a placement between phases or reorder it. Add a stage from the palette. Remove a placement. Set `EXECUTE` or `SKIP` per scope. Edit rule refs. Fork, edit, and revert a block to its `SYSTEM` body.
- Insights. Before a save, the Composer reports a placement in no scope, an artifact no stage produces or consumes, and a dependency cycle. A report warns. It does not block the save.
- Co-editing. Workflow edits are not co-edited in Yjs. A save that starts from a version that is no longer the latest is refused, and the editor reloads.

## Consequences

- `workflowVersionSchema` requires an upstream repository and commit today. A `default` version needs a parent pin instead: the version it was saved from. The baseline fields stay required for `SYSTEM`.
- The catalog store gains writes: fork, save block version, and save workflow version. Reads stay as they are.
- The orchestrator already resolves blocks from the pinned workflow. It needs to resolve a `default` pin and its forks as well, then the sandbox still receives only the stage body.
- Saved scopes from upstream's adaptive composer (`/aidlc compose`) map onto a saved `default` workflow version.

## Considered options

- Edit `SYSTEM` blocks in place. Rejected. A later baseline import would overwrite edits, and a pin would no longer name fixed bytes.
- Fork the whole workflow only, with no block forks. Rejected. The sample forks blocks, and a stage body change is the common edit.
- Co-edit workflows in Yjs. Not now. Immutable saves with a latest-version check are enough for a platform-admin surface.

## Open

None.

## Slice 28 addendum: catalog writes and fork resolution

- A saved version is `owner: default` with a `parent` pin, who saved it, when, and an optional note. A `SYSTEM` version keeps its repository, commit, and source digest. `workflowVersionSchema` is a union on the owner.
- The catalog store writes `forkBlock`, `saveBlock`, `revertBlock`, and `saveWorkflow`, each in one transaction under one advisory lock. Forking twice returns the fork. Saving the head's bytes writes nothing. A block edit names the fork version it started from, and a newer head refuses it.
- The edit base is the latest `default` version, else the latest `SYSTEM` version. A save whose parent is not the edit base is refused with `CatalogConflict`. A save renumbers positions within each phase and stores a scope a placement leaves out as `SKIP`.
- A save pins each stage, scope, and rule to its fork head, else its `SYSTEM` head. A later fork edit does not change a saved version. Saving again picks the edit up.
- Agents, sensors, templates, and knowledge resolve at run time through `resolveBlocks(owner)`. A `default` workflow sees forks over `SYSTEM` blocks. The `SYSTEM` workflow never sees forks.
- A run names its version in `input.workflow`, else it walks the baseline the worker imported. `POST /intents` refuses a version the catalog does not hold. A restart walks the same version as the run it restarts. Choosing the version per space is slice 30.
