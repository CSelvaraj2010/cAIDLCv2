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
