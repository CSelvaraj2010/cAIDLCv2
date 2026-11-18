import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runStageSensors } from "./sensor.js";
import { globRegExp, readWriteSensor, sensorFiresOn, writeSensorCommand, writeSensorsFor } from "./write-sensor.js";

const vendored = (id: string) =>
  readFileSync(new URL(`../../../vendor/aidlc-workflows/core/sensors/aidlc-${id}.md`, import.meta.url), "utf8");

test("the pinned linter and type-check fire on writes; the document sensors fire at the gate", () => {
  assert.equal(sensorFiresOn(vendored("type-check")), "write");
  assert.equal(sensorFiresOn(vendored("linter")), "write");
  for (const id of ["required-sections", "upstream-coverage", "traceability", "claim-sources"]) {
    assert.equal(sensorFiresOn(vendored(id)), "gate", id);
  }
});

test("globs match like upstream's manifests: ** across directories, {a,b} alternatives", () => {
  const ts = globRegExp("**/*.{ts,tsx}");
  assert.ok(ts.test("src/a.ts"));
  assert.ok(ts.test("a.tsx"));
  assert.ok(!ts.test("src/a.js"));
  assert.ok(!ts.test("src/a.ts.map"));
  assert.ok(globRegExp("**/{aidlc-docs,intents}/**").test("x/intents/y/z.md"));
});

test("a write sensor fires only on changed files its glob matches, and never on unsafe paths", () => {
  const sensorBodies = { "type-check": vendored("type-check"), linter: vendored("linter"), "required-sections": vendored("required-sections") };
  const fired = writeSensorsFor({
    sensorIds: ["required-sections", "type-check", "linter"],
    sensorBodies,
    severities: { "type-check": "advisory", linter: "advisory" },
    touched: ["src/b.ts", "src/a.ts", "README.md", "src/a.ts", "src/$(rm -rf x).ts", "src/c.js"],
  });
  assert.deepEqual(fired, [
    { sensorId: "type-check", severity: "advisory", files: ["src/a.ts", "src/b.ts"] },
    { sensorId: "linter", severity: "advisory", files: ["src/a.ts", "src/b.ts", "src/c.js"] },
  ]);
  assert.deepEqual(writeSensorsFor({ sensorIds: ["type-check"], sensorBodies, severities: {}, touched: ["src/slug.js"] }), []);
  assert.match(writeSensorCommand({ sensorId: "linter", files: ["src/a.ts"] }), /--format json -- src\/a\.ts/);
});

test("gate-time sensing leaves write-mode sensors to the sandbox", () => {
  const report = runStageSensors({
    scopeBody: "---\nsensors: on\n---\n",
    stageBody: "---\nsensors:\n  - required-sections\n  - type-check\n---\n",
    sensorBodies: { "required-sections": vendored("required-sections"), "type-check": vendored("type-check") },
    artifactBody: "## Summary\n",
    presentArtifacts: [],
  });
  assert.deepEqual(report.verdicts.map((verdict) => verdict.sensorId), ["required-sections"]);
});

const ts = { sensorId: "type-check", files: ["src/a.ts"] };

test("type-check: clean is PASS; errors in changed files FAIL; elsewhere only is PASS", () => {
  assert.equal(readWriteSensor(ts, "CAIDLC_SENSOR deps\nCAIDLC_SENSOR exit 0\n").verdict, "passed");
  const failed = readWriteSensor(ts, "CAIDLC_SENSOR deps\nsrc/a.ts(3,7): error TS2322: Type 'string' is not assignable to type 'number'.\nCAIDLC_SENSOR exit 2\n");
  assert.equal(failed.verdict, "failed");
  assert.match(failed.detail, /src\/a\.ts:3 TS2322/);
  const elsewhere = readWriteSensor(ts, "CAIDLC_SENSOR deps\nsrc/old.ts(1,1): error TS2322: x\nCAIDLC_SENSOR exit 2\n");
  assert.equal(elsewhere.verdict, "passed");
  assert.match(elsewhere.detail, /1 error\(s\) elsewhere/);
});

test("INCONCLUSIVE when the check could not really run: no config, no tool, or dependencies not installed", () => {
  const cases: [string, RegExp][] = [
    ["CAIDLC_SENSOR no-config\n", /no tsconfig\.json/],
    ["CAIDLC_SENSOR no-checkout\n", /no repository checkout/],
    ["CAIDLC_SENSOR no-deps\nCAIDLC_SENSOR no-tool\n", /tsc is not in the sandbox/],
    ["CAIDLC_SENSOR no-deps\nsrc/a.ts(1,20): error TS2307: Cannot find module 'react'.\nsrc/a.ts(4,1): error TS2339: x\nCAIDLC_SENSOR exit 2\n", /dependencies are not installed/],
    ["killed\n", /printed no result/],
  ];
  for (const [output, detail] of cases) {
    const result = readWriteSensor(ts, output);
    assert.equal(result.verdict, "could_not_run", output);
    assert.match(result.detail, detail);
  }
});

test("linter: errors FAIL, warnings PASS, a crashed eslint is INCONCLUSIVE", () => {
  const lint = { sensorId: "linter", files: ["src/a.ts"] };
  const report = (messages: object[], warningCount = 0) =>
    `CAIDLC_SENSOR deps\nCAIDLC_SENSOR exit ${messages.length > 0 ? 1 : 0}\nCAIDLC_SENSOR json ${JSON.stringify([
      { filePath: "/workspace/repo/src/a.ts", errorCount: messages.length, warningCount, messages },
    ])}\n`;
  const failed = readWriteSensor(lint, report([{ line: 2, ruleId: "no-unused-vars", message: "'x' is unused", severity: 2 }]));
  assert.equal(failed.verdict, "failed");
  assert.match(failed.detail, /src\/a\.ts:2 no-unused-vars/);
  assert.match(readWriteSensor(lint, report([], 3)).detail, /3 warning/);
  assert.equal(readWriteSensor(lint, "CAIDLC_SENSOR no-deps\nCAIDLC_SENSOR exit 2\nCAIDLC_SENSOR json \nCannot find package 'typescript-eslint'\n").verdict, "could_not_run");
});
