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
