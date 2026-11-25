# Issue tracking on Linear, then Jira

Status: accepted, 2026-11-16.

The collaborative AI-DLC sample imports intents from GitHub Issues, GitLab Issues, and Jira Cloud, and writes delivery comments back. cAIDLCv2 hosts code on GitHub and Azure DevOps (`docs/adr/0003-hosted-pull-requests.md`). Its issue trackers are Linear first, then Jira Cloud. The sample's tracker behavior is kept. The providers differ.

## Decision

- Order. Linear is built first. Jira Cloud follows as its own slice, behind the same tracker interface. GitHub Issues, GitLab Issues, and Azure Boards are not built now.
- Binding. A Space binds to a tracker in Space Settings, on the Trackers tab. A Linear binding names one workspace and one or more teams. A Jira binding names one site and one project, as the sample's space-bound delegation does. Owner and Admin set it.
- Intake. The Intake page lists the bound tracker's issues, with search and filters. Accepting an issue opens New Intent with the title from the issue title and the prompt from the description and comments. Jira's document format is converted to Markdown. Attachments are imported with a result for each file.
- Tracker key. The intent records the issue key, such as `ENG-123`, as its `TRACKER` integration wait. The key is shown on the intent's card and can prefix the pull-request title.
- Delivery. The engine comments on the issue with links to the intent, its branches, and its pull requests. When every pull request for the intent has merged, it comments once more. On Linear it also moves the issue to the team's completed state. On Jira it comments only and does not change the status, as the sample does. A tracker write that fails does not fail a completed intent.
- Credentials. A Linear OAuth token or API key, and a Jira OAuth grant, are stored for the Space and read by the worker on the host. The Sandbox, the Harness, and MCP never receive them.

## Consequences

- `tracker: KEY` lines in stage output stay valid. A key that matches the bound tracker links to that issue.
- The Trackers tab in Space Settings and in Platform settings shows Linear, and Jira once its slice lands.
- A `TRACKER` wait is not polled. It closes when the delivery step finishes its tracker sync.

## Considered options

- GitHub Issues and GitLab Issues, as in the sample. Not chosen now. The tracker interface leaves room for them.
- Azure Boards. Not chosen now.

## Slice 27 (2026-11-23)

- Linear is reached through its GraphQL API with the space's personal API key (sent as is) or an OAuth token (sent as Bearer), else the platform's `CAIDLC_LINEAR_TOKEN`. Every tracker call runs on the worker; the web app asks the worker, after checking the member.
- The binding names one or more teams; the workspace is the one the key belongs to. Intake lists the teams' issues that are not completed or canceled, newest change first, searchable by text or key.
- Accepting an issue makes the intent's text from the issue's key and title, description and comments, with attachments listed as links: Linear attachments are links, so each one's result is "linked, not copied". With Auto-start on (ADR 0007) the run starts at once; otherwise a draft opens in Compose with the tracker attached. Either way the key rides the run's input, shows on the Work card, leads the pull-request title, and is the run's `TRACKER` wait.
- After delivery the engine's `tracker-sync` step comments with the intent, branch and pull requests, and closes the `TRACKER` wait. When the merge watcher (slice 26) finishes the run, it comments once more and moves the issue to the team's first completed state. Either failure is recorded as `tracker-sync-failed` and never fails the run.

## Slice 27b (2026-11-23)

- Jira Cloud authenticates with an Atlassian API token and the account's email (Basic auth), for the site stored with the token (`site`, `email` fields), else `CAIDLC_JIRA_TOKEN`, `CAIDLC_JIRA_SITE` and `CAIDLC_JIRA_EMAIL`. A Jira OAuth grant is not built yet. A space links to Linear or Jira, not both; a Jira binding names exactly one project.
- Intake lists the project's issues that are not in the Done status category, by JQL (`text ~` for a search, `key =` for a key), newest change first. The description and comments are converted from Atlassian Document Format to Markdown.
- Accepting copies the issue's small text attachments (text, JSON, XML, YAML, CSV, scripts; within the intent's five attachments of 256 KB) into the intent; others are listed as links. Each file's result is reported. The token is sent only to the site's own attachment URLs.
- Delivery and merge comments are written as ADF. Jira is never moved to another status.

## Slice 34 addendum: delivery comments and close on merge, where people see them

Slices 27 and 27b already comment on the issue when delivery is recorded (`tracker-synced`). When every pull request merges, the delivery watcher comments again and moves a Linear issue to its team's first completed state (`tracker-completed`). Jira only gets the comment. This slice shows where each issue stands and lets a failed sync be retried.

- **Status:** `trackerStatusOf(events)` reads a run's issue state.
  - It starts linked, becomes commented, then merged (with the Linear state it was closed as), or failed with the reason.
  - A later success clears a failure, and the status notes whether the work had merged.
- **Review card:** shows the issue key, linked to the issue, and its state:
  - "comments when delivery is recorded";
  - "commented; closes when every pull request merges" (Linear), or "commented; a merge comment follows" (Jira);
  - "closed as Done" (Linear), or "merge comment posted (Jira status is not changed)";
  - or "sync failed: …", with a Retry tracker sync button.
- **Intake item:** an accepted issue shows where its intent stands: draft open, intent running or failed, "Delivered, commented", "Merged, closed as <state>", or "Tracker sync failed: retry on Review".
- **Retry:** `POST /intents/:id/sync-tracker` posts the delivery comment again, or the merge comment and close once the work merged. It records `tracker-synced` or `tracker-completed` with `retried: true`, or `tracker-sync-failed` again with the reason. A run that is in sync, or that did not come from an issue, is refused.
- **Not checked live:** posting to Linear or Jira needs the user's accounts.
