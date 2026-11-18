import assert from "node:assert/strict";
import test from "node:test";
import { runStageSensors, stageProduces, storedTemplates, templateBodyFor } from "./sensor.js";

const scopeOn = "---\nsensors: on\n---\n";
const scopeOff = "---\nsensors: off\n---\n";

const stage = `---
slug: requirements-analysis
sensors:
  - required-sections
  - upstream-coverage
  - traceability
consumes:
  - artifact: intent-statement
    required: false
    cited: true
  - artifact: business-overview
    required: false
  - artifact: requirements
    required: true
---
# Requirements
`;

function manifest(id: string, severity = "advisory"): string {
  return `---\nid: ${id}\ndefault_severity: ${severity}\nfire_on: gate\n---\n# ${id}\n`;
}

const sensors = {
  "required-sections": manifest("required-sections"),
  "upstream-coverage": manifest("upstream-coverage"),
  traceability: manifest("traceability", "blocking"),
};

test("a scope with sensors off records nothing", () => {
  const report = runStageSensors({
    scopeBody: scopeOff,
    stageBody: stage,
    sensorBodies: sensors,
    artifactBody: "## Intent\n",
    presentArtifacts: ["requirements"],
  });
  assert.equal(report.enabled, false);
  assert.deepEqual(report.verdicts, []);
});

test("required sections pass without a template and report H2 headings", () => {
  const report = runStageSensors({
    scopeBody: scopeOn,
    stageBody: "---\nsensors:\n  - required-sections\n---\n",
    sensorBodies: { "required-sections": sensors["required-sections"] },
    artifactBody: "## 📌 Overview\n### Nested\n## Decisions\n",
    presentArtifacts: [],
  });
  assert.equal(report.enabled, true);
  assert.equal(report.verdicts.length, 1);
  const verdict = report.verdicts[0];
  assert.equal(verdict?.verdict, "passed");
  assert.equal(verdict?.severity, "advisory");
  assert.match(verdict?.detail ?? "", /Overview, Decisions/);
  assert.equal(verdict?.detail.includes("📌"), false);
  assert.equal(verdict?.detail.includes("Nested"), false);
});

test("required sections fail when an applied template heading is missing", () => {
  const template = "## Overview\n## Decisions\n";
  const templates = storedTemplates([
    { type: "stage", id: "requirements", body: "# no\n" },
    { type: "template", id: "requirements", body: template },
  ]);
  const stageBody = "---\nproduces:\n  - requirements\nsensors:\n  - required-sections\n---\n";
  const report = runStageSensors({
    scopeBody: scopeOn,
    stageBody,
    sensorBodies: { "required-sections": sensors["required-sections"] },
    artifactBody: "## Overview\n### Nested\n",
    presentArtifacts: [],
    templateBody: templateBodyFor(templates, stageProduces(stageBody)),
  });
  const verdict = report.verdicts[0];
  assert.equal(verdict?.verdict, "failed");
  assert.match(verdict?.detail ?? "", /Missing Decisions/);
  assert.equal(verdict?.detail.includes("Nested"), false);
});

test("required sections pass when the applied template headings are present", () => {
  const template = "## Overview\n## Decisions\n";
  const templates = storedTemplates([{ type: "template", id: "requirements", body: template }]);
  const stageBody = "---\nproduces:\n  - requirements\nsensors:\n  - required-sections\n---\n";
  const applied = templateBodyFor(templates, stageProduces(stageBody));
  const report = runStageSensors({
    scopeBody: scopeOn,
    stageBody,
    sensorBodies: { "required-sections": sensors["required-sections"] },
    artifactBody: "## 📌 Overview\n### Nested\n## Decisions\n",
    presentArtifacts: [],
    templateBody: applied,
  });
  const verdict = report.verdicts[0];
  assert.equal(verdict?.verdict, "passed");
  assert.match(verdict?.detail ?? "", /Required Overview, Decisions/);
  assert.match(verdict?.detail ?? "", /H2 headings: Overview, Decisions/);
  assert.equal(verdict?.detail.includes("📌"), false);
  assert.equal(verdict?.detail.includes("Nested"), false);
});

test("upstream coverage checks a present required artifact as a whole token", () => {
  const report = runStageSensors({
    scopeBody: scopeOn,
    stageBody: stage,
    sensorBodies: sensors,
    artifactBody: "The nfr-requirements note does not cite the parent.",
    presentArtifacts: ["requirements", "intent-statement"],
  });
  const upstream = report.verdicts.find((verdict) => verdict.sensorId === "upstream-coverage");
  assert.equal(upstream?.verdict, "failed");
  assert.match(upstream?.detail ?? "", /requirements/);
  assert.match(upstream?.detail ?? "", /intent-statement/);
  assert.equal(upstream?.detail.includes("business-overview"), false);
});

test("a citation of the slug passes upstream coverage", () => {
  const report = runStageSensors({
    scopeBody: scopeOn,
    stageBody: stage,
    sensorBodies: sensors,
    artifactBody: "See [[requirements]] and `intent-statement.md`.",
    presentArtifacts: ["requirements", "intent-statement", "business-overview"],
  });
  const upstream = report.verdicts.find((verdict) => verdict.sensorId === "upstream-coverage");
  assert.equal(upstream?.verdict, "passed");
  assert.match(upstream?.detail ?? "", /requirements/);
});

test("an absent consumed artifact is not owed", () => {
  const report = runStageSensors({
    scopeBody: scopeOn,
    stageBody: stage,
    sensorBodies: sensors,
    artifactBody: "summary",
    presentArtifacts: [],
  });
  const upstream = report.verdicts.find((verdict) => verdict.sensorId === "upstream-coverage");
  assert.equal(upstream?.verdict, "passed");
  assert.match(upstream?.detail ?? "", /No consumed artifact is present/);
});

test("traceability cannot run and keeps a blocking severity", () => {
  const report = runStageSensors({
    scopeBody: scopeOn,
    stageBody: stage,
    sensorBodies: sensors,
    artifactBody: "summary",
    presentArtifacts: [],
  });
  const trace = report.verdicts.find((verdict) => verdict.sensorId === "traceability");
  assert.equal(trace?.verdict, "could_not_run");
  assert.equal(trace?.severity, "blocking");
  assert.match(trace?.detail ?? "", /traceability\.json/);
});

test("a stage sensor missing from the catalog fails closed", () => {
  assert.throws(
    () =>
      runStageSensors({
        scopeBody: scopeOn,
        stageBody: "---\nsensors:\n  - linter\n---\n",
        sensorBodies: {},
        artifactBody: "",
        presentArtifacts: [],
      }),
    /linter/,
  );
});
