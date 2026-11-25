import assert from "node:assert/strict";
import test from "node:test";
import { executionMetrics } from "./metric.js";

test("a finished stage records its duration and the run total", () => {
  const metrics = executionMetrics([
    {
      type: "stage-started",
      at: "2026-11-16T00:00:00.000Z",
      payload: { stageInstanceId: "run:code-generation", stageId: "code-generation", attempt: 1 },
    },
    { type: "delivery-recorded", at: "2026-11-16T00:00:01.000Z", payload: {} },
    {
      type: "stage-finished",
      at: "2026-11-16T00:00:01.500Z",
      payload: { stageInstanceId: "run:code-generation", outputSeq: 1 },
    },
    {
      type: "stage-started",
      at: "2026-11-16T00:00:02.000Z",
      payload: { stageInstanceId: "run:build-and-test", stageId: "build-and-test", attempt: 1 },
    },
    {
      type: "stage-finished",
      at: "2026-11-16T00:00:02.000Z",
      payload: { stageInstanceId: "run:build-and-test", outputSeq: 2 },
    },
  ]);
  assert.deepEqual(metrics, [
    {
      metricId: "duration:code-generation",
      name: "duration_ms",
      value: 1500,
      at: "2026-11-16T00:00:01.500Z",
      stageInstanceId: "run:code-generation",
    },
    {
      metricId: "duration:build-and-test",
      name: "duration_ms",
      value: 0,
      at: "2026-11-16T00:00:02.000Z",
      stageInstanceId: "run:build-and-test",
    },
    {
      metricId: "duration",
      name: "duration_ms",
      value: 1500,
      at: "2026-11-16T00:00:02.000Z",
      stageInstanceId: null,
    },
  ]);
});

test("a run with no finished stage records no metric", () => {
  assert.deepEqual(
    executionMetrics([{ type: "gate-opened", at: "2026-11-16T00:00:00.000Z", payload: {} }]),
    [],
  );
});

test("a stage clock that does not pair fails", () => {
  const start = {
    type: "stage-started",
    at: "2026-11-16T00:00:01.000Z",
    payload: { stageInstanceId: "run:code-generation", stageId: "code-generation", attempt: 1 },
  };
  const early = {
    type: "stage-finished",
    at: "2026-11-16T00:00:00.000Z",
    payload: { stageInstanceId: "run:code-generation", outputSeq: 1 },
  };
  const finish = {
    type: "stage-finished",
    at: "2026-11-16T00:00:02.000Z",
    payload: { stageInstanceId: "run:code-generation", outputSeq: 1 },
  };
  assert.throws(() => executionMetrics([early]), /no start/);
  assert.throws(() => executionMetrics([start, early]), /finished before it started/);
  assert.throws(() => executionMetrics([start]), /no finish/);
  assert.throws(() => executionMetrics([start, start]), /started twice/);
  assert.throws(() => executionMetrics([start, finish, finish]), /finished twice/);
});

test("stage usage adds per-stage tokens and cost, then totals over the stages that reported", () => {
  const usage = (stageId: string, at: string, value: unknown) => ({
    type: "stage-usage",
    at,
    payload: { stageInstanceId: `run:${stageId}`, stageId, usage: value },
  });
  const metrics = executionMetrics([
    usage("requirements-analysis", "2026-11-16T10:00:00.000Z", {
      inputTokens: 1000,
      outputTokens: 200,
      cacheReadTokens: 5000,
      costUsd: 0.25,
    }),
    usage("code-generation", "2026-11-16T10:05:00.000Z", {
      inputTokens: 500,
      outputTokens: 100,
      cacheReadTokens: 0,
      costUsd: null,
    }),
    usage("build-and-test", "2026-11-16T10:06:00.000Z", null),
  ]);
  const byId = Object.fromEntries(metrics.map((metric) => [metric.metricId, metric.value]));
  assert.equal(byId["input-tokens:requirements-analysis"], 1000);
  assert.equal(byId["cost:requirements-analysis"], 0.25);
  assert.equal(byId["cost:code-generation"], undefined, "a CLI that reports no price adds no cost");
  assert.equal(byId["input-tokens"], 1500);
  assert.equal(byId["output-tokens"], 300);
  assert.equal(byId["cache-read-tokens"], 5000);
  assert.equal(byId.cost, 0.25);
  assert.equal(byId["input-tokens:build-and-test"], undefined);
  assert.equal(metrics.find((metric) => metric.metricId === "cost")?.stageInstanceId, null);
});

test("stage usage reported twice for one stage is refused", () => {
  const event = {
    type: "stage-usage",
    at: "2026-11-16T10:00:00.000Z",
    payload: {
      stageInstanceId: "run:a",
      stageId: "a",
      usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, costUsd: 0.01 },
    },
  };
  assert.throws(() => executionMetrics([event, event]), /usage twice/);
});

test("a revised stage adds each attempt's duration and usage; the same attempt twice is still refused", () => {
  const at = (second: number) => `2026-11-16T00:00:${String(second).padStart(2, "0")}.000Z`;
  const started = (attempt: number, second: number) => ({
    type: "stage-started",
    at: at(second),
    payload: { stageInstanceId: "run:code-generation", stageId: "code-generation", attempt },
  });
  const finished = (second: number) => ({ type: "stage-finished", at: at(second), payload: { stageInstanceId: "run:code-generation", outputSeq: 1 } });
  const usage = (second: number, inputTokens: number) => ({
    type: "stage-usage",
    at: at(second),
    payload: {
      stageInstanceId: "run:code-generation",
      stageId: "code-generation",
      usage: { inputTokens, outputTokens: 10, cacheReadTokens: 0, costUsd: 0.5 },
    },
  });
  const metrics = executionMetrics([started(1, 0), usage(4, 100), finished(5), started(2, 10), usage(17, 300), finished(18)]);
  const value = (id: string) => metrics.find((metric) => metric.metricId === id)?.value;
  assert.equal(value("duration:code-generation"), 13_000);
  assert.equal(value("duration"), 13_000);
  assert.equal(value("input-tokens:code-generation"), 400);
  assert.equal(value("input-tokens"), 400);
  assert.equal(value("cost:code-generation"), 1);
  assert.throws(() => executionMetrics([started(1, 0), finished(5), started(1, 10), finished(18)]), /started twice/);
});

test("two lanes running the same stage each get their own duration and usage (ADR 0005)", () => {
  const at = (second: number) => new Date(Date.UTC(2026, 10, 24, 1, 0, second)).toISOString();
  const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, costUsd: 0.01 };
  const metrics = executionMetrics([
    { type: "stage-started", at: at(0), payload: { stageInstanceId: "run_1:code-generation--api", stageId: "code-generation", attempt: 1 } },
    { type: "stage-started", at: at(1), payload: { stageInstanceId: "run_1:code-generation--ui", stageId: "code-generation", attempt: 1 } },
    { type: "stage-usage", at: at(2), payload: { stageInstanceId: "run_1:code-generation--api", stageId: "code-generation", usage } },
    { type: "stage-finished", at: at(3), payload: { stageInstanceId: "run_1:code-generation--api", outputSeq: 1 } },
    { type: "stage-usage", at: at(4), payload: { stageInstanceId: "run_1:code-generation--ui", stageId: "code-generation", usage } },
    { type: "stage-finished", at: at(5), payload: { stageInstanceId: "run_1:code-generation--ui", outputSeq: 2 } },
  ] as never);
  const ids = metrics.map((metric) => `${metric.metricId}=${metric.value}`);
  assert.ok(ids.includes("duration:code-generation--api=3000"));
  assert.ok(ids.includes("duration:code-generation--ui=4000"));
  assert.ok(ids.includes("duration=7000"));
  assert.equal(metrics.find((metric) => metric.metricId === "cost")?.value, 0.02);
});
