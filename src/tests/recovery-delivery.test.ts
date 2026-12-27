import { expect, it } from "vitest";
import {
  advanceWorkflowTick, createWorkflowSession, exportRunForgeFile, importRunForgeFile,
  restoreWorkflow, simulateCrash, startWorkflow, task, wf,
} from "../index.js";

function build(shared: boolean) {
  return createWorkflowSession(wf("press", "Print queue",
    ["A", "B"].map((id) => task(id, id, {
      durationTicks: 4, resourceLocks: [shared ? "press" : id],
    })), { maxConcurrency: 2, failurePolicy: "continue-independent" }));
}

it.each([true, false])("keeps recovery receipts across a replay, shared press = %s", (shared) => {
  const s = build(shared);
  startWorkflow(s, "start");
  advanceWorkflowTick(s, "t1");
  expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(shared ? 1 : 2);
  const running = structuredClone(s.engine.runtime.tasks);
  simulateCrash(s);
  const first = restoreWorkflow(s, "recover");
  expect(first.ok).toBe(true);
  expect(s.engine.runtime.tasks).toEqual(running);
  const before = structuredClone(s.events);
  const retry = restoreWorkflow(s, "recover");
  expect(retry).toEqual({ ...first, applied: false, fromCache: true });
  expect(s.events).toEqual(before);

  const other = build(shared);
  expect(importRunForgeFile(other, structuredClone(exportRunForgeFile(s)), "load").ok).toBe(true);
  expect(restoreWorkflow(other, "recover")).toEqual(retry);
  expect(other.events).toEqual(before);
  expect(other.engine.metrics.restoreCount).toBe(1);
});

it("does not erase progress when an import request is delivered twice", () => {
  const s = build(true);
  const file = exportRunForgeFile(build(false));
  const first = importRunForgeFile(s, file, "open");
  expect(first.ok).toBe(true);
  startWorkflow(s, "start");
  advanceWorkflowTick(s, "t1");
  const before = structuredClone(s);
  expect(importRunForgeFile(s, file, "open")).toEqual({ ...first, applied: false, fromCache: true });
  expect(s).toEqual(before);
});

it("restores the durable receipt if the acknowledgement was lost before a second crash", () => {
  const s = build(true);
  startWorkflow(s, "start");
  advanceWorkflowTick(s, "t1");
  simulateCrash(s);
  const first = restoreWorkflow(s, "recover");
  const events = structuredClone(s.events);
  simulateCrash(s);
  expect(restoreWorkflow(s, "recover")).toEqual({ ...first, applied: false, fromCache: true });
  expect(s.crashed).toBe(false);
  expect(s.events).toEqual(events);
  expect(s.engine.processedCommandIds.filter(id => id === "recover")).toHaveLength(1);
});
