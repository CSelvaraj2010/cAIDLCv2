import type { RuleRef } from "./catalog.js";
import { intentSettingsLines, type Depth, type TestStrategy } from "./draft.js";
import { environmentLines, type DeploymentEnvironment } from "./space.js";

/** The fields of a stage block's front matter that prompt assembly reads. */
export type StageHeader = {
  phase: string | null;
  leadAgent: string | null;
  supportAgents: string[];
  produces: string[];
};

/**
 * Reads lead_agent, support_agents, phase, and produces from a stage block's YAML front matter.
 * Only the scalar and plain-list shapes the vendored stages use are read.
 */
export function stageHeader(body: string): StageHeader {
  const header: StageHeader = { phase: null, leadAgent: null, supportAgents: [], produces: [] };
  const lines = body.split(/\r?\n/);
  if (lines[0]?.trim() !== "---") return header;
  let listKey: "supportAgents" | "produces" | null = null;
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim() === "---") break;
    const item = /^\s+-\s+([A-Za-z0-9._-]+)\s*$/.exec(line);
    if (item?.[1] && listKey) {
      header[listKey].push(item[1]);
      continue;
    }
    const pair = /^([a-z_]+):\s*(.*)$/.exec(line);
    if (!pair?.[1]) continue;
    listKey = null;
    const key = pair[1];
    const value = (pair[2] ?? "").trim();
    if (key === "phase" && value) header.phase = value;
    if (key === "lead_agent" && value) header.leadAgent = value;
    if (key === "support_agents" || key === "produces") {
      const target = key === "support_agents" ? "supportAgents" : "produces";
      const inline = /^\[(.*)\]$/.exec(value);
      if (inline) {
        header[target].push(
          ...(inline[1] ?? "")
            .split(",")
            .map((part) => part.trim())
            .filter((part) => part.length > 0),
        );
      } else if (value.length === 0) {
        listKey = target;
      }
    }
  }
  return header;
}

/** Rule refs that apply to one stage: org, team, and project, then that stage's phase rule only. */
export function stageRuleRefs(ruleRefs: readonly RuleRef[], phase: string | null): RuleRef[] {
  return ruleRefs.filter(
    (ref) => ref.layer !== "phase" || (phase !== null && ref.ruleId === `aidlc-phase-${phase}`),
  );
}

export type PromptBlock = { id: string; body: string };

export type StagePromptInput = {
  stageId: string;
  /** The stage can ask the person through ask_question and be resumed with the answers. */
  questions?: boolean;
  scopeId: string;
  intentText: string;
  stageBody: string;
  leadAgent: PromptBlock | null;
  supportAgents: PromptBlock[];
  rules: (PromptBlock & { layer: string })[];
  /** The checkout the stage works in, or null when the space has no bound repository. */
  repository?: {
    name: string;
    branch: string;
    directories?: readonly string[];
    /** The space's further repositories (slice 42), each checked out beside the first. */
    others?: readonly { name: string; directories: readonly string[] }[];
  } | null;
  /** How this run's gates are set. The engine runs them outside the stage. */
  gates?: {
    planApproval: "off" | { answer: string | null };
    summaryConfirmation: boolean;
    stageApproval: boolean;
  };
  /** Set when a person sent this stage back: which revision this is, of how many, and why. */
  revision?: { number: number; of: number; feedback: string } | null;
  /** Notes the person gave with plan approval; every stage reads them. */
  planNotes?: string | null;
  /** Set on a restarted run (ADR 0008): where it restarted from and the person's guidance. Every stage reads it. */
  courseCorrection?: { fromStage: string; guidance: string } | null;
  /** Questions the person already answered earlier in this run. A later stage reads them instead of asking again. */
  answered?: readonly { stageId: string; text: string; answer: string }[];
  /** The space's deployment environments (Space settings > Environment). */
  environments?: readonly DeploymentEnvironment[];
  /** Depth, test strategy, and attachments chosen when the intent was composed. */
  settings?: { depth?: Depth | null; testStrategy?: TestStrategy | null; attachments?: readonly { name: string }[] };
};

/**
 * One stage prompt from catalog blocks, as the sample assembles it: the intent, how to work,
 * the agent personas, the rule layers, then the stage definition. Space records (memory files,
 * the stage diary, code knowledge, domain knowledge) are not copied in; the agent reads them through MCP.
 */
export function assembleStagePrompt(input: StagePromptInput): string {
  const sections: string[] = [
    `# AI-DLC stage: ${input.stageId}`,
    `You are performing one stage of an AI-DLC intent. Scope: ${input.scopeId}.`,
    "## Intent",
    input.intentText.trim(),
    "## How to work",
    [
      "- The caidlc MCP server holds this intent's documents. Read earlier artifacts, the knowledge graph, memory, and knowledge through its tools before you write.",
      "- Write every artifact this stage produces through the caidlc MCP tools.",
      ...(input.repository
        ? [
            ...(input.repository.others && input.repository.others.length > 0
              ? [
                  // Several repositories (slice 42): one folder each, named after the repository.
                  `- Your working directory holds a checkout of each of this space's repositories, in a folder named after it: ${[
                    { name: input.repository.name, directories: input.repository.directories ?? [] },
                    ...input.repository.others,
                  ]
                    .map((repo) => `${repo.name}/${repo.directories.length > 0 ? ` (only ${repo.directories.join(", ")})` : ""}`)
                    .join("; ")}. All are on branch ${input.repository.branch}. Read and edit source files there directly; files outside these folders, or outside a repository's listed directories, are not recorded.`,
                ]
              : [
                  `- Your working directory is a checkout of the ${input.repository.name} repository on branch ${input.repository.branch}. Read and edit source files there directly.`,
                  ...(input.repository.directories && input.repository.directories.length > 0
                    ? [
                        `- Only these directories are checked out: ${input.repository.directories.join(", ")}. Work inside them; changes anywhere else are not recorded.`,
                      ]
                    : []),
                ]),
            "- Change source files only when this stage's definition calls for code changes; stages before code generation analyse and record, they do not fix.",
            "- Do not run git commands. The engine commits and pushes your changes after the stage.",
          ]
        : [
            "- There is no repository checkout. A file you leave in the working directory is not recorded.",
            "- For each source file a unit needs, add a block: a line `file: <unitId> <relative/path>`, the file body, then a line containing only `<<<`.",
          ]),
      input.questions
        ? "- When the stage's question flow asks the person, or you need an answer that changes what you produce and cannot decide it yourself, call the ask_question tool with every question of this round (choices and your recommended answer for each), then end your reply. This conversation resumes with the answers. Never put questions in your reply text."
        : "- Do not ask the person questions in your reply; a gate after the stage collects their answer.",
      "- When the stage is done, reply with a short stage summary.",
      "- If the stage defines units of work, list each as a line `unit: <id> <title>`, and each dependency as `depends: <unit> <other>`; with no dependencies, write no `depends:` line.",
      "- Name a deployment environment with a line `environment: <name>`, and a tracker issue with `tracker: <KEY-123>`.",
    ].join("\n"),
  ];
  if (input.gates) {
    const plan =
      input.gates.planApproval === "off"
        ? "- Plan approval is off for this run. Do not stop after writing a plan: carry on and do the stage's work."
        : `- Plan approval is on, and the person already answered it when the run started${
            input.gates.planApproval.answer ? `: "${input.gates.planApproval.answer}"` : ""
          }. Treat your plan as approved and carry on.`;
    sections.push(
      "## How this engine runs gates",
      [
        "- There is no aidlc engine CLI in this workspace. The engine records state, answers, and approvals itself.",
        input.questions
          ? "- Never stop inside the stage to wait for an approval. Questions for the person go through ask_question only; anything you can decide yourself, decide and record as an assumption in the artifacts."
          : "- Never stop inside the stage to wait for an approval or an answer. Record open questions and the defaults you chose in the artifacts, then finish the stage's work.",
        plan,
        input.gates.summaryConfirmation
          ? "- The person confirms this stage's summary after the stage ends."
          : "- Summary confirmation is off for this run.",
        input.gates.stageApproval
          ? "- The person approves this stage after it ends, and can ask for changes then."
          : "- Stage approval is off for this run.",
      ].join("\n"),
    );
  }
  const settingLines = [
    ...(input.settings ? intentSettingsLines(input.settings) : []),
    ...environmentLines(input.environments ?? []),
  ];
  if (settingLines.length > 0) {
    sections.push("## Intent settings", settingLines.join("\n"));
  }
  if (input.answered && input.answered.length > 0) {
    sections.push(
      "## Questions already answered in this run",
      [
        "The person answered these in earlier stages. Treat the answers as decided; do not ask them again.",
        ...input.answered.map((item) => `- (${item.stageId}) ${item.text}\n  Answer: ${item.answer}`),
      ].join("\n"),
    );
  }
  if (input.courseCorrection) {
    sections.push(
      "## Course correction",
      [
        `A person restarted this intent from the ${input.courseCorrection.fromStage} stage and gave this guidance:`,
        "",
        input.courseCorrection.guidance
          .trim()
          .split(/\r?\n/)
          .map((line) => `> ${line}`)
          .join("\n"),
        "",
        `- Stages before ${input.courseCorrection.fromStage} are kept; read their artifacts through the caidlc MCP tools.`,
        "- Work from this stage onward was set aside. Follow the guidance where it differs from earlier results or answers.",
      ].join("\n"),
    );
  }
  if (input.planNotes?.trim()) {
    sections.push("## Notes from plan approval", input.planNotes.trim());
  }
  if (input.revision) {
    sections.push(
      `## Revision ${input.revision.number} of ${input.revision.of}`,
      [
        "The person reviewed this stage's last result and asked for changes:",
        "",
        input.revision.feedback
          .trim()
          .split(/\r?\n/)
          .map((line) => `> ${line}`)
          .join("\n"),
        "",
        "- Revise the work this stage already produced; do not start over. Read the earlier artifacts through the caidlc MCP tools" +
          (input.repository ? " and the files already on the branch" : "") +
          ".",
        "- Address every point above. If a point cannot be done, say so and why in the stage summary.",
        "- Write the revised artifacts through the MCP tools as usual; they replace the earlier versions.",
        "- Start the stage summary with what changed in this revision.",
      ].join("\n"),
    );
  }
  if (input.leadAgent) {
    sections.push(`## Lead agent: ${input.leadAgent.id}`, withoutFrontMatter(input.leadAgent.body));
  }
  for (const agent of input.supportAgents) {
    sections.push(`## Support agent: ${agent.id}`, withoutFrontMatter(agent.body));
  }
  for (const rule of input.rules) {
    sections.push(`## Rules (${rule.layer}): ${rule.id}`, withoutFrontMatter(rule.body));
  }
  sections.push(`## Stage definition: ${input.stageId}`, input.stageBody.trim());
  return `${sections.join("\n\n")}\n`;
}

function withoutFrontMatter(body: string): string {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n?/.exec(body);
  return (match ? body.slice(match[0].length) : body).trim();
}
