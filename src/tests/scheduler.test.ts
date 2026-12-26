import { describe, expect, it } from "vitest";
import {
  advanceWorkflowTick,
  cancelWorkflow,
  compareTaskPriority,
  startWorkflow,
  task,
  wf,
} from "../index.js";
import {
  freshSession,
  runToEnd,
  statusOf,
  taskOf,
  tickOfType,
} from "./helpers.js";

function step(session: import("../index.js").WorkflowSession, count: number) {
  for (let i = 0; i < count; i++) {
    const r = advanceWorkflowTick(session, `s-${i}`);
    if (!r.ok) throw new Error(`step failed: ${r.error}`);
  }
}

describe("Scheduler", () => {
  it("10. a single ready task starts on the first tick", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 1 })],
      { maxConcurrency: 2, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    expect(taskOf(s, "A").status).toBe("pending");
    step(s, 1);
    expect(taskOf(s, "A").status).toBe("running");
    expect(taskOf(s, "A").attempt).toBe(1);
    runToEnd(s);
    expect(s.engine.runtime.status).toBe("succeeded");
  });

  it("11. maxConcurrency is never exceeded", () => {
    const w = wf(
      "w",
      "W",
      [1, 2, 3, 4].map((i) => task(`T${i}`, `T${i}`, { durationTicks: 2 })),
      { maxConcurrency: 2, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    const started = (id: string) => tickOfType(s, "TASK_STARTED", id);
    const finished = (id: string) => tickOfType(s, "TASK_SUCCEEDED", id);
    // two batches
    expect(started("T1")).toEqual([1]);
    expect(started("T2")).toEqual([1]);
    expect(started("T3")).toEqual([3]);
    expect(started("T4")).toEqual([3]);
    expect(finished("T1")).toEqual([3]);
    expect(finished("T4")).toEqual([5]);
    expect(s.engine.metrics.maxConcurrentObserved).toBe(2);
  });

  it("12. a task starts only after all its dependencies succeeded", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1 }),
        task("B", "B", { durationTicks: 1 }),
        task("C", "C", { durationTicks: 1 }),
        task("D", "D", { dependsOn: ["A", "B", "C"], durationTicks: 1 }),
      ],
      { maxConcurrency: 3, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    step(s, 1);
    // D must not be ready before A/B/C complete
    expect(taskOf(s, "D").status).not.toBe("running");
    runToEnd(s);
    const dStart = tickOfType(s, "TASK_STARTED", "D");
    const aEnd = tickOfType(s, "TASK_SUCCEEDED", "A");
    const bEnd = tickOfType(s, "TASK_SUCCEEDED", "B");
    const cEnd = tickOfType(s, "TASK_SUCCEEDED", "C");
    // D may only start no earlier than the tick its dependencies succeeded in
    expect(dStart[0]).toBeGreaterThanOrEqual(aEnd[0]!);
    expect(dStart[0]).toBeGreaterThanOrEqual(bEnd[0]!);
    expect(dStart[0]).toBeGreaterThanOrEqual(cEnd[0]!);
    expect(statusOf(s, "D")).toBe("succeeded");
  });

  it("13. a failed dependency blocks its successors", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { behavior: "always-fail", durationTicks: 1 }),
        task("B", "B", { dependsOn: ["A"], durationTicks: 1 }),
      ],
      { maxConcurrency: 2, failurePolicy: "stop" },
    );
    const s = runToEnd(freshSession(w));
    expect(statusOf(s, "A")).toBe("failed");
    expect(statusOf(s, "B")).toBe("blocked");
    expect(s.engine.runtime.status).toBe("failed");
  });

  it("14. independent branches continue when another branch fails (continue-independent)", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { behavior: "always-fail", durationTicks: 1 }),
        task("B", "B", { dependsOn: ["A"], durationTicks: 2 }),
        task("C", "C", { durationTicks: 1 }),
        task("D", "D", { dependsOn: ["C"], durationTicks: 1 }),
      ],
      { maxConcurrency: 2, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    expect(statusOf(s, "A")).toBe("failed");
    expect(statusOf(s, "B")).toBe("blocked");
    expect(statusOf(s, "C")).toBe("succeeded");
    expect(statusOf(s, "D")).toBe("succeeded");
    expect(s.engine.runtime.status).toBe("failed");
  });

  it("15. a task that has waited longer is scheduled first", () => {
    const w = wf(
      "w",
      "W",
      [
        task("L", "L", { durationTicks: 3 }),
        task("E", "E", { durationTicks: 1 }),
        task("G", "G", { durationTicks: 1 }),
        task("F", "F", { dependsOn: ["G"], durationTicks: 1 }),
      ],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    const started = (id: string) => tickOfType(s, "TASK_STARTED", id)[0]!;
    // F (natural first) must NOT start before G, because G waited much longer.
    expect(started("G")).toBeLessThan(started("F"));
    // E and G tied on waiting -> natural order E before G.
    expect(started("E")).toBeLessThan(started("G"));
  });

  it("16. deeper dependency depth wins ties on waiting", () => {
    const w = wf(
      "w",
      "W",
      [
        task("root", "root", { durationTicks: 1 }),
        task("deep", "deep", { dependsOn: ["root"], durationTicks: 1 }),
      ],
      { maxConcurrency: 2, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    step(s, 2);
    expect(compareTaskPriority("deep", "root", { deep: 0, root: 0 }, { deep: 1, root: 0 })).toBeLessThan(0);
    expect(compareTaskPriority("root", "deep", { deep: 0, root: 0 }, { deep: 1, root: 0 })).toBeGreaterThan(0);
    expect(s.engine.dependencyDepth["deep"]).toBe(1);
    expect(s.engine.dependencyDepth["root"]).toBe(0);
  });

  it("17. natural task id order breaks ties", () => {
    const waiting = { "task-10": 1, "task-2": 1 };
    const depth = { "task-10": 0, "task-2": 0 };
    expect(compareTaskPriority("task-10", "task-2", waiting, depth)).toBeGreaterThan(0);
    expect(compareTaskPriority("task-2", "task-10", waiting, depth)).toBeLessThan(0);
  });

  it("18. nothing runs before the workflow is started", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 1 })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    const r = advanceWorkflowTick(s, "early");
    expect(r.ok).toBe(false);
    expect(s.events).toHaveLength(0);
    expect(s.engine.runtime.currentTick).toBe(0);
  });

  it("19. cancelling a running workflow releases locks and cancels running tasks", () => {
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
    step(s, 1);
    const r = cancelWorkflow(s, "cancel");
    expect(r.ok).toBe(true);
    expect(s.engine.runtime.status).toBe("cancelled");
    expect(taskOf(s, "A").status).toBe("cancelled");
    expect(taskOf(s, "B").status).toBe("cancelled");
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
    // no further ticks possible
    const t = advanceWorkflowTick(s, "t");
    expect(t.ok).toBe(false);
  });

  it("20. cancel does not trigger retry", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", {
          behavior: "fail-once",
          durationTicks: 1,
          retryPolicy: { maxAttempts: 3, initialBackoffTicks: 1, multiplier: 1, maxBackoffTicks: 3 },
        }),
      ],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    step(s, 2); // A started tick1, fails tick2, retry scheduled
    const retries = s.events.filter((e) => e.type === "TASK_RETRY_SCHEDULED");
    expect(retries).toHaveLength(1);
    cancelWorkflow(s, "cancel");
    expect(taskOf(s, "A").status).toBe("cancelled");
    const retryAfter = s.events.filter((e) => e.type === "TASK_RETRY_SCHEDULED");
    expect(retryAfter).toHaveLength(1);
  });
});
