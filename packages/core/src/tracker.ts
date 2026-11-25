import { z } from "zod";

/**
 * Issue trackers (ADR 0006, slice 27). Linear comes first; Jira Cloud follows in slice 27b behind the same
 * interface. A tracker token stays on the worker host: it is never returned, logged, or written to a record.
 */
export const trackerKinds = ["linear", "jira"] as const;

export type TrackerKind = (typeof trackerKinds)[number];

export const issueKeySchema = z.string().regex(/^[A-Z][A-Z0-9]+-[1-9][0-9]*$/);

/** A space's tracker binding: which workspace teams (Linear) its Intake lists. */
export const trackerBindingSchema = z.object({
  kind: z.enum(trackerKinds),
  /** Linear team keys, like ENG. */
  teams: z.array(z.object({ id: z.string().min(1), key: z.string().regex(/^[A-Z][A-Z0-9]{0,9}$/), name: z.string().min(1) })).min(1).max(20),
}).superRefine((value, context) => {
  // A Jira binding names one site (from its credential) and one project, as the sample's delegation does.
  if (value.kind === "jira" && value.teams.length !== 1) {
    context.addIssue({ code: "custom", path: ["teams"], message: "A Jira space binds to exactly one project" });
  }
});

export type TrackerBinding = z.infer<typeof trackerBindingSchema>;

export type TrackerTeam = TrackerBinding["teams"][number];

export type TrackerIssue = {
  id: string;
  key: string;
  title: string;
  url: string;
  state: string;
  team: string;
  priority: number | null;
  labels: string[];
  updatedAt: string;
};

export type TrackerIssueDetail = TrackerIssue & {
  description: string;
  comments: { author: string; body: string; at: string }[];
  attachments: { title: string; url: string; mimeType?: string; size?: number }[];
};

/** The tracker an intent came from, kept in its input and shown on its card. */
export const intentTrackerSchema = z.object({
  kind: z.enum(trackerKinds),
  key: issueKeySchema,
  id: z.string().min(1).max(200),
  url: z.string().url(),
});

export type IntentTracker = z.infer<typeof intentTrackerSchema>;

export interface Tracker {
  kind: TrackerKind;
  teams(): Promise<TrackerTeam[]>;
  issues(input: { teams: readonly string[]; query?: string; first?: number }): Promise<TrackerIssue[]>;
  issue(idOrKey: string): Promise<TrackerIssueDetail>;
  comment(issueId: string, body: string): Promise<void>;
  /** Moves the issue to its team's first completed state. Jira does not (ADR 0006). */
  complete?(issueId: string): Promise<string | null>;
  /** An attachment's text, for one the tracker hosts itself (Jira); null when it will not fetch it. */
  download?(url: string): Promise<string | null>;
}

export class TrackerError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "TrackerError";
  }
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
}>;

const ISSUE_FIELDS = `id identifier title url priority updatedAt state { name type } team { key } labels { nodes { name } }`;

type IssueNode = {
  id: string;
  identifier: string;
  title: string;
  url: string;
  priority: number | null;
  updatedAt: string;
  state: { name: string } | null;
  team: { key: string } | null;
  labels: { nodes: { name: string }[] } | null;
};

function toIssue(node: IssueNode): TrackerIssue {
  return {
    id: node.id,
    key: node.identifier,
    title: node.title,
    url: node.url,
    state: node.state?.name ?? "",
    team: node.team?.key ?? "",
    priority: node.priority,
    labels: (node.labels?.nodes ?? []).map((label) => label.name),
    updatedAt: node.updatedAt,
  };
}

/** Linear's GraphQL API with a personal API key (sent as is) or an OAuth token (sent as Bearer). */
export function linearTracker(input: { token: string; fetch?: Fetch; endpoint?: string }): Tracker {
  const call = (input.fetch ?? (fetch as unknown as Fetch)) as Fetch;
  const endpoint = input.endpoint ?? "https://api.linear.app/graphql";
  const authorization = input.token.startsWith("lin_api_") ? input.token : `Bearer ${input.token}`;
  const gql = async <T>(query: string, variables: Record<string, unknown>, doing: string): Promise<T> => {
    const response = await call(endpoint, {
      method: "POST",
      headers: { authorization, "content-type": "application/json", "user-agent": "caidlc" },
      body: JSON.stringify({ query, variables }),
    });
    const body = (await response.json().catch(() => ({}))) as { data?: T; errors?: { message: string; extensions?: { code?: string } }[] };
    if (response.status === 401 || body.errors?.some((error) => error.extensions?.code === "AUTHENTICATION_ERROR")) {
      throw new TrackerError(401, `Could not ${doing}: the Linear key was refused`);
    }
    if (!response.ok || body.errors?.length || !body.data) {
      throw new TrackerError(response.status, `Could not ${doing}: ${body.errors?.[0]?.message ?? `Linear answered ${response.status}`}`);
    }
    return body.data;
  };
  return {
    kind: "linear",
    async teams() {
      const data = await gql<{ teams: { nodes: { id: string; key: string; name: string }[] } }>(
        "query Teams { teams(first: 100) { nodes { id key name } } }",
        {},
        "list Linear teams",
      );
      return data.teams.nodes.map((team) => ({ id: team.id, key: team.key, name: team.name }));
    },
    async issues(request) {
      const filter: Record<string, unknown> = {
        team: { key: { in: [...request.teams] } },
        state: { type: { nin: ["completed", "canceled"] } },
      };
      const query = request.query?.trim();
      if (query) {
        filter.or = issueKeySchema.safeParse(query.toUpperCase()).success
          ? [{ number: { eq: Number(query.split("-")[1]) }, team: { key: { eq: query.split("-")[0]?.toUpperCase() } } }]
          : [{ title: { containsIgnoreCase: query } }, { description: { containsIgnoreCase: query } }];
      }
      const data = await gql<{ issues: { nodes: IssueNode[] } }>(
        `query Issues($filter: IssueFilter, $first: Int) { issues(filter: $filter, first: $first, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } } }`,
        { filter, first: Math.min(Math.max(request.first ?? 50, 1), 100) },
        "list Linear issues",
      );
      return data.issues.nodes.map(toIssue);
    },
    async issue(idOrKey) {
      const data = await gql<{
        issue: IssueNode & {
          description: string | null;
          comments: { nodes: { body: string; createdAt: string; user: { name: string } | null }[] };
          attachments: { nodes: { title: string; url: string }[] };
        };
      }>(
        `query Issue($id: String!) { issue(id: $id) { ${ISSUE_FIELDS} description comments(first: 50) { nodes { body createdAt user { name } } } attachments(first: 50) { nodes { title url } } } }`,
        { id: idOrKey },
        `read Linear issue ${idOrKey}`,
      );
      return {
        ...toIssue(data.issue),
        description: data.issue.description ?? "",
        comments: data.issue.comments.nodes
          .map((comment) => ({ author: comment.user?.name ?? "someone", body: comment.body, at: comment.createdAt }))
          .sort((left, right) => left.at.localeCompare(right.at)),
        attachments: data.issue.attachments.nodes.map((attachment) => ({ title: attachment.title, url: attachment.url })),
      };
    },
    async comment(issueId, body) {
      await gql<{ commentCreate: { success: boolean } }>(
        "mutation Comment($input: CommentCreateInput!) { commentCreate(input: $input) { success } }",
        { input: { issueId, body } },
        "comment on the Linear issue",
      );
    },
    async complete(issueId) {
      const data = await gql<{ issue: { team: { states: { nodes: { id: string; name: string; position: number }[] } } } }>(
        `query Done($id: String!) { issue(id: $id) { team { states(filter: { type: { eq: "completed" } }) { nodes { id name position } } } } }`,
        { id: issueId },
        "find the team's completed state",
      );
      const done = [...data.issue.team.states.nodes].sort((left, right) => left.position - right.position)[0];
      if (!done) return null;
      await gql<{ issueUpdate: { success: boolean } }>(
        "mutation Done($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }",
        { id: issueId, input: { stateId: done.id } },
        "move the Linear issue to its completed state",
      );
      return done.name;
    },
  };
}

/**
 * New Intent's text from an accepted issue (ADR 0006): its title, its description, and its comments, with
 * attachments listed as links. Each attachment's result is reported, since Linear attachments are links.
 */
export function intentFromIssue(
  issue: TrackerIssueDetail,
  imported: readonly { url: string; name: string }[] = [],
): { text: string; attachments: { title: string; result: string }[] } {
  const parts = [`${issue.key}: ${issue.title}`];
  if (issue.description.trim()) parts.push("", issue.description.trim());
  if (issue.comments.length > 0) {
    parts.push("", "Comments on the issue:");
    for (const comment of issue.comments) parts.push("", `${comment.author} (${comment.at.slice(0, 10)}):`, comment.body.trim());
  }
  if (issue.attachments.length > 0) {
    parts.push("", "Attachments on the issue:");
    for (const attachment of issue.attachments) {
      const copy = imported.find((item) => item.url === attachment.url);
      parts.push(copy ? `- ${attachment.title}: attached to this intent as ${copy.name}` : `- [${attachment.title}](${attachment.url})`);
    }
  }
  parts.push("", `Tracker: ${issue.url}`);
  return {
    text: parts.join("\n").slice(0, 20_000),
    attachments: issue.attachments.map((attachment) => {
      const copy = imported.find((item) => item.url === attachment.url);
      return { title: attachment.title, result: copy ? `imported as ${copy.name}` : "linked in the intent text; the file itself was not copied" };
    }),
  };
}

/** The comment a delivery leaves on the issue: the intent, its branch, and its pull requests. */
export function deliveryComment(input: {
  intentUrl: string;
  branch: string | null;
  pullRequests: readonly { url: string | null; number: number | null; head: string }[];
  merged?: boolean;
}): string {
  const lines = [input.merged ? "Every pull request for this intent has merged." : "The AI-DLC intent for this issue delivered its work.", ""];
  lines.push(`- Intent: ${input.intentUrl}`);
  if (input.branch) lines.push(`- Branch: \`${input.branch}\``);
  for (const request of input.pullRequests) {
    lines.push(request.url ? `- Pull request${request.number ? ` #${request.number}` : ""}: ${request.url}` : `- Branch for review: \`${request.head}\``);
  }
  return lines.join("\n");
}

/**
 * Where a run's tracker issue stands (slice 34), from the run's events: linked when accepted, commented once
 * delivery commented on it, closed once its work merged (Linear moves it to a completed state; Jira only gets
 * the comment), or failed when the last sync could not reach the tracker. A later success clears a failure.
 */
export type TrackerStatus = {
  kind: TrackerKind;
  key: string;
  url: string;
  state: "linked" | "commented" | "merged" | "failed";
  /** The completed state Linear moved the issue to; null for Jira, which is never moved. */
  completedAs: string | null;
  error: string | null;
  /** The work had merged when the sync failed: a retry closes rather than comments. */
  merged: boolean;
};

export function trackerStatusOf(events: readonly { type: string; payload?: unknown }[]): TrackerStatus | null {
  let status: TrackerStatus | null = null;
  let merged = false;
  for (const event of events) {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    if (event.type === "tracker-linked") {
      const parsed = intentTrackerSchema.pick({ kind: true, key: true, url: true }).safeParse(payload);
      if (parsed.success) status = { ...parsed.data, state: "linked", completedAs: null, error: null, merged: false };
      continue;
    }
    if (!status) continue;
    if (event.type === "delivery-merged") merged = true;
    if (event.type === "tracker-synced") status = { ...status, state: status.state === "merged" ? "merged" : "commented", error: null };
    if (event.type === "tracker-completed") {
      status = { ...status, state: "merged", completedAs: typeof payload.state === "string" ? payload.state : null, error: null };
    }
    if (event.type === "tracker-sync-failed") {
      status = { ...status, state: "failed", error: typeof payload.message === "string" ? payload.message : "The tracker could not be reached" };
    }
  }
  return status ? { ...status, merged } : null;
}
