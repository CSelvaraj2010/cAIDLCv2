# Collaboration and membership on Postgres

Status: accepted, 2026-11-16. It replaces the "Membership stays out" lines in `docs/adr/0001-sample-models-on-postgres.md`. The rest of 0001 stands.

The goal is to mirror the collaborative AI-DLC sample as closely as possible. The sample makes a Space a team surface: members with roles, live intent progress, presence, co-editing before a start, and discussions. It runs that on Cognito, an API Gateway WebSocket API, a Yjs server on ECS Fargate, and DynamoDB. cAIDLCv2 keeps those responsibilities and keeps Postgres and Docker, as 0001 already does for the process state, the catalog, and the sandbox.

## Decision

- Identity and members. A person signs in to the web app. A member row in Postgres ties that person to a Space with one Role: Owner, Admin, or Member. Platform admin is a separate flag for the catalog and the platform settings. WorkOS AuthKit signs people in, including enterprise SSO over OIDC or SAML. The web app holds the WorkOS session. People's identities live at WorkOS. Postgres keeps the member row, keyed by the WorkOS user id. An Owner or Admin invites a member by email and sets the Role. The member row is written when that person first signs in. WorkOS directory sync (SCIM) does not add or remove members yet. WorkOS organizations and roles are not the member record: the member row stays ours, so a Role keeps the words in `CONTEXT.md`.
- Access. Every read and write in the web app checks the member row for that Space. A non-member gets 403. Live channels take a short-lived signed scope token, as the sample does with a 10-minute HMAC token. A removed member keeps access at most until that token expires.
- Live intent channel. The orchestrator already appends execution events, gates, and outputs in Postgres. A trigger sends `NOTIFY` for each row. The web server listens and forwards to every member subscribed to `intent:<intentId>`. This replaces the sample's DynamoDB writes broadcast through API Gateway WebSocket. There is still no polling in the orchestrator.
- Co-editing. A Yjs server runs as a Node process beside the web app. It persists document updates in Postgres. It holds a draft intent's prompt, scope, and attachments while members compose. Starting the intent snapshots that state onto the Execution, as runtime settings are snapshotted today.
- Presence. Yjs awareness carries who is on a co-edited surface. The live intent channel carries who is viewing an intent.
- Discussions. Threads and messages live in Postgres, attached to an intent, an artifact, or a question. A thread can be resolved and reopened. Owner and Admin can redact a message. The orchestrator does not schedule from discussions.
- Gates. Any member can answer a gate. The answer records which member gave it. Answering still resumes the same run.

## Consequences

- A person's identity lives at WorkOS, not in Postgres. A WorkOS outage blocks sign-in. It does not stop a running orchestrator.
- The sandbox, the harness, and MCP do not change. Members never reach the sandbox, and the sandbox never receives member data.
- The worker must run as a long-lived service with a control API, so the web app can start, answer, and cancel runs for members. The CLI becomes a client of that API.
- A draft intent becomes part of this loop. A start no longer opens at `RUNNING` directly.
- "Membership" in the glossary already names a placement's `EXECUTE` or `SKIP` status in a scope. Space access uses the words Member and Role instead.

## Considered options

- Better Auth, self-hosted with its tables in Postgres. Chosen first, then replaced by WorkOS on 2026-11-16, for its hosted SSO, SAML, and directory sync.
- WorkOS directory sync (SCIM) for members. Deferred. Members are invited by hand first.
- Clerk or Auth0. Not chosen. WorkOS covers the same sign-in and adds enterprise SSO.
- Cognito, API Gateway WebSocket, and DynamoDB connections, as in the sample. Rejected for the same reason as 0001: one local Postgres holds the records.
- Server-sent events only, with no Yjs. Rejected. It covers live progress but not co-editing before a start.
- A hosted realtime service. Rejected. It would hold intent content outside Postgres.

## Open

None.
