import assert from "node:assert/strict";
import test from "node:test";
import {
  assertHonoredSettings,
  defaultBoardAutomation,
  defaultRuntimeSettings,
  parseBoardAutomation,
  executionHeaderSchema,
  executionOpenSchema,
  runtimeSettingsSchema,
  snapshotPark,
  stageEnv,
  stageHarness,
} from "./index.js";

const intentId = "8b1b0a4e-2d3c-4f5a-9b6c-7d8e9f0a1b2c";
const spaceId = "11111111-1111-4111-8111-111111111111";
const workflow = { owner: "SYSTEM" as const, workflowId: "aidlc-v2", version: 1 };

test("default runtime settings are a complete snapshot", () => {
  const settings = runtimeSettingsSchema.parse(defaultRuntimeSettings);
  assert.equal(settings.cli, "claude");
  assert.equal(settings.model, "claude-opus-5-5");
  assert.equal(settings.parkReleaseSeconds, 300);
  assert.equal(settings.parallelism, 1);
  assert.equal(settings.prStrategy, "intent-pr");
});

test("a snapshot rejects a partial settings object", () => {
  assert.equal(runtimeSettingsSchema.safeParse({ cli: "claude" }).success, false);
  assert.equal(runtimeSettingsSchema.safeParse({ ...defaultRuntimeSettings, parallelism: 0 }).success, false);
  assert.equal(runtimeSettingsSchema.safeParse({ ...defaultRuntimeSettings, parallelism: 33 }).success, false);
  assert.equal(runtimeSettingsSchema.safeParse({ ...defaultRuntimeSettings, prStrategy: "intent" }).success, false);
  assert.equal(runtimeSettingsSchema.safeParse({ ...defaultRuntimeSettings, model: "" }).success, false);
});

test("opening a run requires the space snapshot", () => {
  const open = {
    executionId: "run_1",
    intentId,
    workflow,
    scopeId: "bugfix",
    spaceId,
    settings: defaultRuntimeSettings,
  };
  assert.equal(executionOpenSchema.safeParse(open).success, true);
  const { settings: _settings, ...withoutSettings } = open;
  assert.equal(executionOpenSchema.safeParse(withoutSettings).success, false);
});

test("this loop honors claude, codex, and opencode, and both pull request strategies", () => {
  assert.doesNotThrow(() => assertHonoredSettings(defaultRuntimeSettings));
  assert.doesNotThrow(() =>
    assertHonoredSettings({ ...defaultRuntimeSettings, model: "claude-sonnet-4-5" }),
  );
  assert.doesNotThrow(() =>
    assertHonoredSettings({ ...defaultRuntimeSettings, cli: "codex", prStrategy: "pr-per-unit" }),
  );
  assert.doesNotThrow(() => assertHonoredSettings({ ...defaultRuntimeSettings, cli: "opencode" }));
  assert.throws(() => assertHonoredSettings({ ...defaultRuntimeSettings, cli: "kiro" }), /kiro/);
  assert.throws(() => stageHarness("kiro"), /kiro/);
  // Construction lanes honor parallelism 1 to 32 (ADR 0005).
  assert.doesNotThrow(() => assertHonoredSettings({ ...defaultRuntimeSettings, parallelism: 2 }));
  assert.doesNotThrow(() => assertHonoredSettings({ ...defaultRuntimeSettings, parallelism: 32 }));
  assert.throws(
    () => assertHonoredSettings({ ...defaultRuntimeSettings, model: "claude opus" }),
    /Model id/,
  );
  const commands = {
    claude: /claude -p --output-format stream-json --verbose .*--mcp-config \/workspace\/\.caidlc\/mcp\.json/,
    codex: /CODEX_HOME=\/workspace\/\.caidlc\/codex .*codex exec --json/,
    opencode: /OPENCODE_CONFIG=\/workspace\/\.caidlc\/opencode\.json .*opencode run --format json/,
  } as const;
  for (const cli of ["claude", "codex", "opencode"] as const) {
    const prepared = stageEnv(cli, {
      modelToken: "stage-token",
      model: "claude-opus-5-5",
      mcpUrl: "http://127.0.0.1:9/mcp",
      mcpToken: "mcp-token-value",
    });
    assert.match(prepared.command, commands[cli]);
    assert.equal(stageHarness(cli).command, prepared.command);
    assert.doesNotMatch(prepared.command, /stage-token|mcp-token-value/);
    assert.equal(Object.hasOwn(prepared.env, "DATABASE_URL"), false);
    assert.equal(prepared.env.CAIDLC_MCP_HOST, "127.0.0.1");
    assert.deepEqual(Object.keys(prepared.env).sort(), [
      "CAIDLC_MCP_HOST",
      "CAIDLC_MCP_TOKEN",
      "CAIDLC_MCP_URL",
      "CAIDLC_MODEL",
      "CAIDLC_MODEL_TOKEN",
    ]);
  }
});

test("park release is immediate at zero and a wait after that", () => {
  assert.deepEqual(snapshotPark(null), { when: "unspecified" });
  assert.deepEqual(snapshotPark({ ...defaultRuntimeSettings, parkReleaseSeconds: 0 }), {
    when: "immediate",
  });
  assert.deepEqual(snapshotPark(defaultRuntimeSettings), { when: "after", seconds: 300 });
});

test("a header opened before the snapshot has no space", () => {
  const header = executionHeaderSchema.parse({
    executionId: "run_1",
    intentId,
    status: "SUCCEEDED",
    workflow,
    scopeId: "bugfix",
    spaceId: null,
    settings: null,
  });
  assert.equal(header.settings, null);
  assert.equal(
    executionHeaderSchema.safeParse({ ...header, spaceId, settings: null }).success,
    false,
  );
  assert.equal(
    executionHeaderSchema.safeParse({ ...header, spaceId: null, settings: defaultRuntimeSettings }).success,
    false,
  );
});

test("Work board automation is off by default and survives snapshots that predate it (ADR 0007)", () => {
  const { automation: _automation, ...older } = defaultRuntimeSettings;
  const settings = runtimeSettingsSchema.parse(older);
  assert.deepEqual(settings.automation, defaultBoardAutomation);
  assert.equal(settings.automation.autoStart.on, false);
  assert.equal(settings.automation.autoApprovePlans.on, false);
  assert.equal(settings.automation.defaultScopeId, null);
  assert.deepEqual(parseBoardAutomation(null), defaultBoardAutomation);
  assert.deepEqual(parseBoardAutomation({ autoStart: { on: "yes" } }), defaultBoardAutomation);
  const on = {
    autoStart: { on: true, setBy: { id: "p1", name: "Ada" } },
    autoApprovePlans: { on: true, setBy: { id: "p1", name: "Ada" } },
    defaultScopeId: "bugfix",
  };
  assert.deepEqual(parseBoardAutomation(on), on);
  assert.deepEqual(runtimeSettingsSchema.parse({ ...defaultRuntimeSettings, automation: on }).automation, on);
});

test("modelFor (slice 39): the space's override, then the tenant default, then the built-in model; a space from before keeps its one model", async () => {
  const { modelFor, builtinModels } = await import("./space.js");
  const migrated = { cli: "claude" as const, model: "claude-haiku-5-5", models: { claude: "claude-haiku-5-5" } };
  assert.equal(modelFor(migrated, "claude"), "claude-haiku-5-5");
  assert.equal(modelFor(migrated, "codex", { codex: "gpt-5.5-mini" }), "gpt-5.5-mini");
  assert.equal(modelFor(migrated, "opencode"), builtinModels.opencode);
  // Cleared overrides follow the tenant even for the recommended CLI.
  assert.equal(modelFor({ cli: "claude", model: "claude-haiku-5-5", models: {} }, "claude", { claude: "claude-sonnet-5-5" }), "claude-sonnet-5-5");
  // Not migrated yet: the legacy model is the recommended CLI's.
  assert.equal(modelFor({ cli: "claude", model: "claude-haiku-5-5" }, "claude", { claude: "claude-sonnet-5-5" }), "claude-haiku-5-5");
  assert.equal(modelFor({ cli: "claude", model: "claude-haiku-5-5" }, "codex"), builtinModels.codex);
});
