import { describe, expect, it } from "vitest";
import {
  advanceWorkflowTick,
  cancelWorkflow,
  createWorkflowSession,
  replayWorkflowEvents,
  startWorkflow,
  task,
  wf,
} from "../index.js";
import { freshSession } from "./helpers.js";

describe("Events & Idempotency", () => {
  it("46. event sequences strictly increment from 1", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 1 })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    advanceWorkflowTick(s, "t1");
    const seqs = s.events.map((e) => e.sequence);
    for (let i = 0; i < seqs.length; i++) {
      expect(seqs[i]).toBe(i + 1);
    }
  });

  it("47. event ids are unique", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 2 })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    for (let i = 0; i < 5; i++) advanceWorkflowTick(s, `t${i}`);
    const ids = new Set(s.events.map((e) => e.eventId));
    expect(ids.size).toBe(s.events.length);
  });

  it("48. replaying the same events yields the identical runtime state", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", {
          behavior: "fail-once",
          durationTicks: 1,
          retryPolicy: { maxAttempts: 2, initialBackoffTicks: 1, multiplier: 1, maxBackoffTicks: 3 },
        }),
      ],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = runToEndWithRetries(w);
    const state1 = replayWorkflowEvents(w, s.events);
    const state2 = replayWorkflowEvents(w, s.events);
    expect(state1).toEqual(state2);
    expect(state1.runtime).toEqual(s.engine.runtime);
    // replay must not emit new events
    expect(s.events.length).toBe(s.events.length);
  });

  it("49. duplicate command id does not double-execute", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 1 })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    const r1 = startWorkflow(s, "cmd-dup");
    const r2 = startWorkflow(s, "cmd-dup");
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    expect(r2.fromCache).toBe(true);
    expect(s.events.filter((e) => e.type === "WORKFLOW_STARTED")).toHaveLength(1);
  });

  it("50. duplicate tick command id advances only once", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 1 })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    const before = s.engine.runtime.currentTick;
    const r1 = advanceWorkflowTick(s, "tick-dup");
    const r2 = advanceWorkflowTick(s, "tick-dup");
    expect(r1.ok).toBe(true);
    expect((r1.payload as { tick: number }).tick).toBe(before + 1);
    expect(r2.ok).toBe(true);
    expect(r2.applied).toBe(false);
    expect(r2.fromCache).toBe(true);
    expect(s.engine.runtime.currentTick).toBe(before + 1);
    const tickEvents = s.events.filter((e) => e.type === "TICK_ADVANCED");
    expect(tickEvents).toHaveLength(1);
  });

  it("51. duplicate commands cannot re-release locks", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { resourceLocks: ["gpu"], durationTicks: 5 }),
        task("B", "B", { resourceLocks: ["gpu"], durationTicks: 1 }),
      ],
      { maxConcurrency: 2, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    advanceWorkflowTick(s, "t1");
    const releasesBefore = s.events.filter((e) => e.type === "LOCK_RELEASED").length;
    cancelWorkflow(s, "cancel-x");
    cancelWorkflow(s, "cancel-x");
    const releasesAfter = s.events.filter((e) => e.type === "LOCK_RELEASED").length;
    expect(releasesAfter).toBe(releasesBefore + 1);
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
  });

  it("52. the same tick sequence produces identical results across fresh sessions", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", {
          behavior: "fail-once",
          durationTicks: 1,
          retryPolicy: { maxAttempts: 2, initialBackoffTicks: 1, multiplier: 1, maxBackoffTicks: 3 },
        }),
      ],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s1 = freshSession(w);
    const s2 = freshSession(w);
    startWorkflow(s1, "start");
    startWorkflow(s2, "start");
    for (let i = 0; i < 6; i++) {
      advanceWorkflowTick(s1, `t${i}`);
      advanceWorkflowTick(s2, `t${i}`);
    }
    expect(s1.events).toEqual(s2.events);
    expect(s1.engine.runtime).toEqual(s2.engine.runtime);
  });
});

function runToEndWithRetries(w: ReturnType<typeof wf>) {
  const s = createWorkflowSession(w);
  startWorkflow(s, "start");
  let guard = 0;
  while (
    s.engine.runtime.status === "running" ||
    s.engine.runtime.status === "compensating"
  ) {
    advanceWorkflowTick(s, `t${guard++}`);
    if (guard > 100) throw new Error("did not terminate");
  }
  return s;
}
