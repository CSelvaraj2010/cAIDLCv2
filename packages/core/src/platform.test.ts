import assert from "node:assert/strict";
import test from "node:test";
import { agentPolicyProblem, chooseToolchain, defaultPlatformSettings, parsePlatformSettings, platformSettingsSchema } from "./platform.js";

test("a fresh platform offers the three runnable CLIs and any model", () => {
  assert.deepEqual(defaultPlatformSettings.agents.clis, ["claude", "opencode", "codex"]);
  assert.equal(agentPolicyProblem(defaultPlatformSettings.agents, { cli: "codex", model: "gpt-x" }), null);
  assert.match(agentPolicyProblem(defaultPlatformSettings.agents, { cli: "kiro", model: "m" }) ?? "", /does not offer the kiro CLI/);
  assert.match(agentPolicyProblem({ clis: ["claude"], models: ["claude-opus-5-5"] }, { cli: "claude", model: "claude-haiku-5-5" }) ?? "", /model claude-haiku-5-5/);
  assert.deepEqual(parsePlatformSettings({ agents: { clis: [] } }), defaultPlatformSettings);
});

test("toolchains: ids are unique, standard is reserved, the default must exist, and a withdrawn pick falls back", () => {
  const java = { id: "java", name: "Java 21", image: "registry.example/stage-java:21", description: "" };
  assert.equal(platformSettingsSchema.safeParse({ ...defaultPlatformSettings, toolchains: [java, java] }).success, false);
  assert.equal(platformSettingsSchema.safeParse({ ...defaultPlatformSettings, toolchains: [{ ...java, id: "standard" }] }).success, false);
  assert.equal(platformSettingsSchema.safeParse({ ...defaultPlatformSettings, defaultToolchain: "java" }).success, false);
  assert.equal(platformSettingsSchema.safeParse({ ...defaultPlatformSettings, toolchains: [{ ...java, image: "--privileged" }] }).success, false);
  const settings = platformSettingsSchema.parse({ ...defaultPlatformSettings, toolchains: [java], defaultToolchain: "java" });
  assert.equal(chooseToolchain(settings, "caidlc-stage:local", null).id, "java");
  assert.equal(chooseToolchain(settings, "caidlc-stage:local", "standard").image, "caidlc-stage:local");
  assert.equal(chooseToolchain(settings, "caidlc-stage:local", "gone").id, "java");
});
