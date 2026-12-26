import { describe, expect, it } from "vitest";
import {
  advanceWorkflowTick,
  pauseWorkflow,
  resumeWorkflow,
  startWorkflow,
  task,
  wf,
} from "../index.js";
import { freshSession, taskOf } from "./helpers.js";

const retry = (
  maxAttempts: number,
  initialBackoffTicks: number,
) => ({ maxAttempts, initialBackoffTicks, multiplier: 1, maxBackoffTicks: 10 });

describe("Pause / Resume", () => {
  it("36. paused ticks advance no progress and start no tasks", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 5 })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    advanceWorkflowTick(s, "t1"); // A starts
    const p = pauseWorkflow(s, "pause");
    expect(p.ok).toBe(true);
    const before = { ...taskOf(s, "A") };
    const tickBefore = s.engine.runtime.currentTick;
    const eventsBefore = s.events.length;
    for (let i = 0; i < 5; i++) advanceWorkflowTick(s, `p${i}`);
    expect(taskOf(s, "A").progressTicks).toBe(before.progressTicks);
    expect(s.engine.runtime.currentTick).toBe(tickBefore);
    expect(s.events.length).toBe(eventsBefore);
    expect(taskOf(s, "A").status).toBe("running");
  });

  it("37. paused ticks advance no retries", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", {
        behavior: "fail-once",
        durationTicks: 1,
        retryPolicy: retry(2, 2),
      })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    advanceWorkflowTick(s, "t1");
    advanceWorkflowTick(s, "t2"); // A fails, waiting-retry nextRetry=4
    expect(taskOf(s, "A").status).toBe("waiting-retry");
    pauseWorkflow(s, "pause");
    for (let i = 0; i < 4; i++) advanceWorkflowTick(s, `p${i}`);
    expect(taskOf(s, "A").status).toBe("waiting-retry");
    expect(taskOf(s, "A").nextRetryTick).toBe(4);
    expect(s.events.filter((e) => e.type === "TASK_READY")).toHaveLength(1);
  });

  it("38. resume continues exactly where it left off", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 3 })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    advanceWorkflowTick(s, "t1");
    advanceWorkflowTick(s, "t2"); // progress 1
    pauseWorkflow(s, "pause");
    advanceWorkflowTick(s, "p1");
    const r = resumeWorkflow(s, "resume");
    expect(r.ok).toBe(true);
    advanceWorkflowTick(s, "t3");
    advanceWorkflowTick(s, "t4");
    advanceWorkflowTick(s, "t5");
    advanceWorkflowTick(s, "t6");
    expect(s.engine.runtime.status).toBe("succeeded");
    expect(taskOf(s, "A").status).toBe("succeeded");
    const succ = s.events.find((e) => e.type === "TASK_SUCCEEDED" && e.taskId === "A")!;
    // started tick1 + duration 3 = succeeded tick4
    expect(succ.tick).toBe(4);
    expect(s.events.some((e) => e.type === "WORKFLOW_PAUSED")).toBe(true);
    expect(s.events.some((e) => e.type === "WORKFLOW_RESUMED")).toBe(true);
  });
});
