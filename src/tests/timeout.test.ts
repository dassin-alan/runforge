import { describe, expect, it } from "vitest";
import { task, wf } from "../index.js";
import { freshSession, payloadOf, runToEnd, statusOf, taskOf } from "./helpers.js";

const retry = (
  maxAttempts: number,
  initialBackoffTicks: number,
  multiplier: number,
  maxBackoffTicks: number,
) => ({ maxAttempts, initialBackoffTicks, multiplier, maxBackoffTicks });

describe("Timeout", () => {
  it("32. no timeout fires when the task finishes within the limit", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 2, timeoutTicks: 5 })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    expect(statusOf(s, "A")).toBe("succeeded");
    expect(s.events.filter((e) => e.type === "TASK_TIMED_OUT")).toHaveLength(0);
  });

  it("33. timeout fires when the deadline is reached", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", {
        durationTicks: 10,
        timeoutTicks: 3,
        retryPolicy: retry(1, 0, 1, 0),
      })],
      { maxConcurrency: 1, failurePolicy: "stop" },
    );
    const s = runToEnd(freshSession(w));
    const timeouts = s.events.filter((e) => e.type === "TASK_TIMED_OUT" && e.taskId === "A");
    expect(timeouts).toHaveLength(1);
    expect(timeouts[0]!.tick).toBe(4); // started tick1 -> tick1+timeout(3)
    expect(statusOf(s, "A")).toBe("failed");
    expect(taskOf(s, "A").failureReason).toBe("timeout");
  });

  it("34. timeout then retry then final failure", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", {
        durationTicks: 5,
        timeoutTicks: 2,
        retryPolicy: retry(2, 1, 1, 3),
      })],
      { maxConcurrency: 1, failurePolicy: "stop" },
    );
    const s = runToEnd(freshSession(w));
    const timeouts = s.events.filter((e) => e.type === "TASK_TIMED_OUT" && e.taskId === "A");
    expect(timeouts).toHaveLength(2);
    expect(timeouts.map((e) => e.tick)).toEqual([3, 6]);
    const retries = s.events.filter((e) => e.type === "TASK_RETRY_SCHEDULED" && e.taskId === "A");
    expect(retries).toHaveLength(1);
    const starts = s.events.filter((e) => e.type === "TASK_STARTED" && e.taskId === "A");
    expect(starts.map((e) => e.tick)).toEqual([1, 4]);
    expect(statusOf(s, "A")).toBe("failed");
  });

  it("35. timeout releases the task's locks", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", {
          resourceLocks: ["gpu"],
          durationTicks: 5,
          timeoutTicks: 2,
          retryPolicy: retry(2, 1, 1, 3),
        }),
        task("B", "B", { resourceLocks: ["gpu"], durationTicks: 1 }),
      ],
      { maxConcurrency: 2, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    const bStart = s.events.find((e) => e.type === "TASK_STARTED" && e.taskId === "B")!;
    const aTimeout = s.events.find((e) => e.type === "TASK_TIMED_OUT" && e.taskId === "A")!;
    // B may only start after A's first timeout released the gpu lock
    expect(bStart.tick).toBeGreaterThanOrEqual(aTimeout.tick);
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
    expect(payloadOf(aTimeout).attempt).toBe(1);
  });
});
