import assert from "node:assert/strict";
import test from "node:test";
import { credentialValueSchema, openSecret, platformCredential, sealSecret, secretKey } from "./credential.js";
import { deploymentEnvironmentsSchema, environmentLines } from "./space.js";
import { assembleStagePrompt } from "./stage-prompt.js";

const key = secretKey("k".repeat(40));

test("a sealed credential opens with the same key only, and tampering is caught", () => {
  const sealed = sealSecret("sk-ant-example-1234", key);
  assert.doesNotMatch(sealed, /sk-ant/);
  assert.equal(openSecret(sealed, key), "sk-ant-example-1234");
  // Each seal uses a fresh nonce.
  assert.notEqual(sealSecret("same", key), sealSecret("same", key));
  assert.throws(() => openSecret(sealed, secretKey("x".repeat(40))));
  const bytes = Buffer.from(sealed, "base64url");
  bytes.writeUInt8((bytes.at(-1) ?? 0) ^ 1, bytes.length - 1);
  assert.throws(() => openSecret(bytes.toString("base64url"), key));
  assert.throws(() => secretKey("short"), /CAIDLC_SECRET_KEY/);
});

test("a key is one line of sane length; the platform level is the worker's environment", () => {
  assert.equal(credentialValueSchema.parse("  sk-ant-abcdefgh  "), "sk-ant-abcdefgh");
  assert.equal(credentialValueSchema.safeParse("short").success, false);
  assert.equal(credentialValueSchema.safeParse("sk-ant-abc\ndef").success, false);
  assert.equal(platformCredential("anthropic", { CAIDLC_MODEL_TOKEN: "sk-env" }), "sk-env");
  assert.equal(platformCredential("openai", { CAIDLC_MODEL_TOKEN: "sk-env" }), undefined);
  assert.equal(platformCredential("github", { CAIDLC_GITHUB_TOKEN: "" }), undefined);
});

test("a space's deployment environments reach every stage's prompt", () => {
  const environments = deploymentEnvironmentsSchema.parse([
    { name: "staging", url: "https://staging.example.com" },
    { name: "prod", protected: true, notes: "Deploys on Tuesdays" },
  ]);
  assert.equal(deploymentEnvironmentsSchema.safeParse([{ name: "a" }, { name: "a" }]).success, false);
  assert.equal(deploymentEnvironmentsSchema.safeParse([{ name: "Prod Env" }]).success, false);
  assert.deepEqual(environmentLines([]), []);
  const prompt = assembleStagePrompt({
    stageId: "deployment-execution",
    scopeId: "bugfix",
    intentText: "Ship it",
    stageBody: "---\nslug: deployment-execution\n---\n# Deploy",
    leadAgent: null,
    supportAgents: [],
    rules: [],
    environments,
  });
  assert.match(prompt, /## Intent settings\n\n- The space deploys to 2 environments\. Name the one a stage targets with `environment: <name>`\./);
  assert.match(prompt, /  - staging \(https:\/\/staging\.example\.com\)\n  - prod: protected, a person approves before anything deploys here\. Deploys on Tuesdays/);
});
