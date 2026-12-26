import { describe, expect, it } from "vitest";
import {
  advanceWorkflowTick,
  cancelWorkflow,
  createEngineState,
  releaseTaskLocks,
  startWorkflow,
  task,
  tryAcquireLocks,
  wf,
} from "../index.js";
import { freshSession, runToEnd, statusOf, taskOf, tickOfType } from "./helpers.js";

describe("Resource Locks", () => {
  it("18. acquiring a free lock succeeds", () => {
    const w = wf("w", "W", [task("A", "A", { resourceLocks: ["gpu"] })]);
    const engine = createEngineState(w);
    expect(tryAcquireLocks(engine, "A", w.tasks)).toBe(true);
    expect(engine.runtime.activeLocks["gpu"]).toBe("A");
  });

  it("19. a conflicting lock blocks acquisition", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { resourceLocks: ["gpu"] }), task("B", "B", { resourceLocks: ["gpu"] })],
    );
    const engine = createEngineState(w);
    expect(tryAcquireLocks(engine, "A", w.tasks)).toBe(true);
    expect(tryAcquireLocks(engine, "B", w.tasks)).toBe(false);
    expect(engine.runtime.activeLocks["gpu"]).toBe("A");
  });

  it("20. multi-lock acquisition is atomic (no partial acquisition)", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { resourceLocks: ["gpu", "db"] }),
        task("B", "B", { resourceLocks: ["gpu"] }),
      ],
    );
    const engine = createEngineState(w);
    expect(tryAcquireLocks(engine, "A", w.tasks)).toBe(true);
    // B takes gpu, so A's re-acquisition of [gpu, db] must fail atomically
    expect(tryAcquireLocks(engine, "B", w.tasks)).toBe(false);
    // A must not hold any partial lock
    const engine2 = createEngineState(w);
    expect(tryAcquireLocks(engine2, "B", w.tasks)).toBe(true);
    expect(tryAcquireLocks(engine2, "A", w.tasks)).toBe(false);
    expect(engine2.runtime.activeLocks["gpu"]).toBe("B");
    expect(engine2.runtime.activeLocks["db"]).toBeUndefined();
    // task with multiple locks: verify both are set together or neither
    const engine3 = createEngineState(w);
    expect(tryAcquireLocks(engine3, "A", w.tasks)).toBe(true);
    expect(engine3.runtime.activeLocks["gpu"]).toBe("A");
    expect(engine3.runtime.activeLocks["db"]).toBe("A");
  });

  it("21. locks are released on success", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { resourceLocks: ["gpu"], durationTicks: 1 }),
        task("B", "B", { resourceLocks: ["gpu"], durationTicks: 1 }),
      ],
      { maxConcurrency: 2, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
    expect(tickOfType(s, "TASK_STARTED", "B")[0]!).toBeGreaterThan(
      tickOfType(s, "TASK_STARTED", "A")[0]!,
    );
    expect(statusOf(s, "A")).toBe("succeeded");
    expect(statusOf(s, "B")).toBe("succeeded");
  });

  it("22. locks are released on final failure", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", {
          behavior: "always-fail",
          resourceLocks: ["gpu"],
          durationTicks: 1,
          retryPolicy: { maxAttempts: 1, initialBackoffTicks: 0, multiplier: 1, maxBackoffTicks: 0 },
        }),
      ],
      { maxConcurrency: 1, failurePolicy: "stop" },
    );
    const s = runToEnd(freshSession(w));
    expect(statusOf(s, "A")).toBe("failed");
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
  });

  it("23. locks are released on timeout", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", {
          resourceLocks: ["gpu"],
          durationTicks: 5,
          timeoutTicks: 2,
          retryPolicy: { maxAttempts: 1, initialBackoffTicks: 0, multiplier: 1, maxBackoffTicks: 0 },
        }),
      ],
      { maxConcurrency: 1, failurePolicy: "stop" },
    );
    const s = runToEnd(freshSession(w));
    expect(statusOf(s, "A")).toBe("failed");
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
  });

  it("24. no lock leaks after cancel", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { resourceLocks: ["gpu", "db"], durationTicks: 10 }),
        task("B", "B", { resourceLocks: ["gpu", "cache"], durationTicks: 10 }),
      ],
      { maxConcurrency: 2, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    advanceWorkflowTick(s, "t1");
    expect(Object.keys(s.engine.runtime.activeLocks).length).toBeGreaterThan(0);
    cancelWorkflow(s, "cancel");
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
    expect(taskOf(s, "A").status).toBe("cancelled");
    expect(taskOf(s, "B").status).toBe("cancelled");
  });

  it("25. releaseTaskLocks releases only the given task's locks", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { resourceLocks: ["gpu"] }),
        task("C", "C", { resourceLocks: ["db"] }),
      ],
    );
    const engine = createEngineState(w);
    tryAcquireLocks(engine, "A", w.tasks);
    tryAcquireLocks(engine, "C", w.tasks);
    const released = releaseTaskLocks(engine, "A");
    expect(released.sort()).toEqual(["gpu"]);
    expect(engine.runtime.activeLocks["gpu"]).toBeUndefined();
    expect(engine.runtime.activeLocks["db"]).toBe("C");
  });
});
