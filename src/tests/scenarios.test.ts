import { describe, expect, it } from "vitest";
import {
  SCENARIOS,
  restoreWorkflow,
  simulateCrash,
  task,
  validateWorkflowGraph,
  wf,
} from "../index.js";
import { freshSession, payloadOf, runtimeStateEquals, runToEnd, statusOf, taskOf, tickOfType } from "./helpers.js";

describe("Challenge Scenarios", () => {
  it("Scenario 1 — Happy DAG completes with all tasks succeeded", () => {
    const def = SCENARIOS.find((s) => s.id === "scenario-1-happy-dag")!.definition;
    const s = runToEnd(freshSession(def));
    expect(s.engine.runtime.status).toBe("succeeded");
    for (const t of def.tasks) {
      expect(statusOf(s, t.id)).toBe("succeeded");
    }
    // D starts only after B and C succeeded
    const dStart = tickOfType(s, "TASK_STARTED", "D")[0]!;
    const bEnd = tickOfType(s, "TASK_SUCCEEDED", "B")[0]!;
    const cEnd = tickOfType(s, "TASK_SUCCEEDED", "C")[0]!;
    expect(dStart).toBeGreaterThanOrEqual(bEnd);
    expect(dStart).toBeGreaterThanOrEqual(cEnd);
    expect(s.engine.metrics.maxConcurrentObserved).toBe(2);
  });

  it("Scenario 2 — Retry Recovery: attempt 1 fails, waits 2 ticks, attempt 2 succeeds", () => {
    const def = SCENARIOS.find((s) => s.id === "scenario-2-retry-recovery")!.definition;
    const s = runToEnd(freshSession(def));
    expect(statusOf(s, "A")).toBe("succeeded");
    expect(taskOf(s, "A").attempt).toBe(2);
    const failTick = tickOfType(s, "TASK_ATTEMPT_FAILED", "A")[0]!;
    const retryStart = tickOfType(s, "TASK_STARTED", "A")[1]!;
    expect(retryStart - failTick).toBe(2);
    const retryEvt = s.events.find((e) => e.type === "TASK_RETRY_SCHEDULED" && e.taskId === "A")!;
    expect(payloadOf(retryEvt).nextRetryTick).toBe(failTick + 2);
  });

  it("Scenario 3 — Backoff Ladder produces delays 1,2,3 and final failure", () => {
    const def = SCENARIOS.find((s) => s.id === "scenario-3-backoff-ladder")!.definition;
    const s = runToEnd(freshSession(def));
    expect(statusOf(s, "A")).toBe("failed");
    const retries = s.events.filter((e) => e.type === "TASK_RETRY_SCHEDULED" && e.taskId === "A");
    expect(retries.map((e) => payloadOf(e).backoffTicks)).toEqual([1, 2, 3]);
    expect(s.engine.runtime.status).toBe("failed");
  });

  it("Scenario 4 — Lock Contention: A and B never run in parallel", () => {
    const def = SCENARIOS.find((s) => s.id === "scenario-4-lock-contention")!.definition;
    const s = runToEnd(freshSession(def));
    expect(s.engine.runtime.status).toBe("succeeded");
    const aStart = tickOfType(s, "TASK_STARTED", "A")[0]!;
    const aEnd = tickOfType(s, "TASK_SUCCEEDED", "A")[0]!;
    const bStart = tickOfType(s, "TASK_STARTED", "B")[0]!;
    const bEnd = tickOfType(s, "TASK_SUCCEEDED", "B")[0]!;
    const cStart = tickOfType(s, "TASK_STARTED", "C")[0]!;
    const cEnd = tickOfType(s, "TASK_SUCCEEDED", "C")[0]!;
    // B may only start once A has fully finished (gpu hand-off), so A and B
    // are never running simultaneously.
    expect(bStart).toBeGreaterThanOrEqual(aEnd);
    expect(bStart).toBeLessThanOrEqual(bEnd);
    expect(aStart).toBeLessThan(aEnd);
    // C holds a different lock and runs in parallel with A from tick 1.
    expect(cStart).toBe(1);
    expect(aStart).toBe(1);
    expect(cEnd).toBe(aEnd);
    expect(s.engine.metrics.maxConcurrentObserved).toBe(2);
  });

  it("Scenario 5 — Timeout then retry then final failure with lock release", () => {
    const def = SCENARIOS.find((s) => s.id === "scenario-5-timeout-retry")!.definition;
    const s = runToEnd(freshSession(def));
    expect(statusOf(s, "A")).toBe("failed");
    expect(taskOf(s, "A").failureReason).toBe("timeout");
    expect(s.events.filter((e) => e.type === "TASK_TIMED_OUT")).toHaveLength(2);
    // every timeout was followed by lock release
    const timeouts = s.events.filter((e) => e.type === "TASK_TIMED_OUT");
    for (const t of timeouts) {
      const release = s.events.find(
        (e) => e.type === "LOCK_RELEASED" && e.taskId === "A" && e.sequence > t.sequence,
      );
      expect(release).toBeDefined();
    }
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
    expect(s.engine.metrics.timeoutCount).toBe(2);
  });

  it("Scenario 6 — Continue Independent: B blocked, C/D continue, workflow fails", () => {
    const def = SCENARIOS.find((s) => s.id === "scenario-6-continue-independent")!.definition;
    const s = runToEnd(freshSession(def));
    expect(statusOf(s, "A")).toBe("failed");
    expect(statusOf(s, "B")).toBe("blocked");
    expect(statusOf(s, "C")).toBe("succeeded");
    expect(statusOf(s, "D")).toBe("succeeded");
    expect(s.engine.runtime.status).toBe("failed");
  });

  it("Scenario 7 — Compensation runs undo-B before undo-A", () => {
    const def = SCENARIOS.find((s) => s.id === "scenario-7-compensation")!.definition;
    const s = runToEnd(freshSession(def));
    expect(s.engine.runtime.status).toBe("compensated");
    const b = s.events.find((e) => e.type === "COMPENSATION_SUCCEEDED" && e.taskId === "undo-B")!;
    const a = s.events.find((e) => e.type === "COMPENSATION_SUCCEEDED" && e.taskId === "undo-A")!;
    expect(b).toBeDefined();
    expect(a).toBeDefined();
    expect(b.sequence).toBeLessThan(a.sequence);
    expect(statusOf(s, "undo-A")).toBe("compensated");
    expect(statusOf(s, "undo-B")).toBe("compensated");
  });

  it("Scenario 8 — Crash Recovery: >=60 events, >=2 snapshots, restore equals pre-crash", () => {
    const def = SCENARIOS.find((s) => s.id === "scenario-8-crash-recovery")!.definition;
    const s = runToEnd(freshSession(def));
    expect(s.events.length).toBeGreaterThanOrEqual(60);
    expect(s.snapshots.length).toBeGreaterThanOrEqual(2);
    expect(s.engine.runtime.status).toBe("succeeded");
    const preCrash = structuredClone(s.engine.runtime);
    simulateCrash(s);
    const r = restoreWorkflow(s, "restore-sc8");
    expect(r.ok).toBe(true);
    expect(runtimeStateEquals(s.engine.runtime, preCrash)).toBe(true);
    // corrupt newest snapshot -> falls back to older, state still correct
    const newest = [...s.snapshots].sort((a, b) => a.eventSequence - b.eventSequence).pop()!;
    const idx = s.snapshots.indexOf(newest);
    s.snapshots[idx] = { ...newest, checksum: "0".repeat(16) };
    const pre2 = structuredClone(s.engine.runtime);
    simulateCrash(s);
    const r2 = restoreWorkflow(s, "restore-sc8b");
    expect(r2.ok).toBe(true);
    expect((r2.payload as { snapshotEventSequence: number | null }).snapshotEventSequence).toBeLessThan(newest.eventSequence);
    expect(runtimeStateEquals(s.engine.runtime, pre2)).toBe(true);
    // corrupt all -> full replay, state still correct
    for (let i = 0; i < s.snapshots.length; i++) {
      s.snapshots[i] = { ...s.snapshots[i]!, checksum: "0".repeat(16) };
    }
    const pre3 = structuredClone(s.engine.runtime);
    simulateCrash(s);
    const r3 = restoreWorkflow(s, "restore-sc8c");
    expect(r3.ok).toBe(true);
    expect((r3.payload as { source: string }).source).toBe("full-replay");
    expect(runtimeStateEquals(s.engine.runtime, pre3)).toBe(true);
  });

  it("every built-in scenario passes graph validation", () => {
    for (const sc of SCENARIOS) {
      const r = validateWorkflowGraph(sc.definition);
      expect({ scenario: sc.id, errors: r.errors }).toMatchObject({ scenario: sc.id, errors: [] });
    }
  });

  it("a custom maxConcurrency=1 workflow is fully serial", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1 }),
        task("B", "B", { durationTicks: 1 }),
        task("C", "C", { durationTicks: 1 }),
      ],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    const starts = ["A", "B", "C"].map((id) => tickOfType(s, "TASK_STARTED", id)[0]!);
    expect(starts).toEqual([1, 2, 3]);
    expect(s.engine.metrics.maxConcurrentObserved).toBe(1);
  });

  it("a custom maxConcurrency=8 workflow schedules all tasks in the first tick", () => {
    const w = wf(
      "w",
      "W",
      [1, 2, 3, 4, 5, 6, 7, 8].map((i) => task(`T${i}`, `T${i}`, { durationTicks: 1 })),
      { maxConcurrency: 8, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    for (const id of ["T1", "T2", "T3", "T4", "T5", "T6", "T7", "T8"]) {
      expect(tickOfType(s, "TASK_STARTED", id)[0]).toBe(1);
    }
    expect(s.engine.metrics.maxConcurrentObserved).toBe(8);
  });
});
