import { describe, expect, it } from "vitest";
import {
  advanceWorkflowTick,
  calculateBackoff,
  startWorkflow,
  task,
  wf,
} from "../index.js";
import { freshSession, payloadOf, runToEnd, statusOf, taskOf } from "./helpers.js";

const retry = (
  maxAttempts: number,
  initialBackoffTicks: number,
  multiplier: number,
  maxBackoffTicks: number,
) => ({ maxAttempts, initialBackoffTicks, multiplier, maxBackoffTicks });

describe("Retry & Backoff", () => {
  it("25. fail-once recovers on the second attempt", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", {
        behavior: "fail-once",
        durationTicks: 2,
        retryPolicy: retry(2, 2, 1, 5),
      })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    expect(statusOf(s, "A")).toBe("succeeded");
    expect(taskOf(s, "A").attempt).toBe(2);
    const starts = s.events.filter((e) => e.type === "TASK_STARTED" && e.taskId === "A");
    expect(starts.map((e) => payloadOf(e).attempt)).toEqual([1, 2]);
    expect(starts.map((e) => e.tick)).toEqual([1, 5]);
  });

  it("26. retry attempt increments are tracked on the runtime", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", {
        behavior: "fail-once",
        durationTicks: 1,
        retryPolicy: retry(3, 1, 1, 5),
      })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    expect(taskOf(s, "A").attempt).toBe(2);
    expect(s.engine.metrics.retryCount).toBe(1);
  });

  it("27. backoff with initial=1 gives delay 1", () => {
    const policy = retry(4, 1, 1, 10);
    expect(calculateBackoff(1, policy)).toBe(1);
    expect(calculateBackoff(2, policy)).toBe(1);
    expect(calculateBackoff(3, policy)).toBe(1);
  });

  it("28. exponential backoff multiplies by the multiplier", () => {
    const policy = retry(4, 2, 2, 100);
    expect(calculateBackoff(1, policy)).toBe(2);
    expect(calculateBackoff(2, policy)).toBe(4);
    expect(calculateBackoff(3, policy)).toBe(8);
  });

  it("29. backoff is capped at maxBackoffTicks", () => {
    const policy = retry(4, 2, 2, 5);
    expect(calculateBackoff(1, policy)).toBe(2);
    expect(calculateBackoff(2, policy)).toBe(4);
    expect(calculateBackoff(3, policy)).toBe(5);
    expect(calculateBackoff(4, policy)).toBe(5);
  });

  it("30. backoff ladder 1,2,3 then final failure (maxAttempts=4)", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", {
        behavior: "always-fail",
        durationTicks: 1,
        retryPolicy: retry(4, 1, 2, 3),
      })],
      { maxConcurrency: 1, failurePolicy: "stop" },
    );
    const s = runToEnd(freshSession(w));
    const retries = s.events.filter((e) => e.type === "TASK_RETRY_SCHEDULED" && e.taskId === "A");
    expect(retries).toHaveLength(3);
    expect(retries.map((e) => payloadOf(e).backoffTicks)).toEqual([1, 2, 3]);
    // A starts tick1 (duration 1) so it fails on ticks 2,4,7 -> retries at 3,6,10
    expect(retries.map((e) => payloadOf(e).nextRetryTick)).toEqual([3, 6, 10]);
    expect(statusOf(s, "A")).toBe("failed");
    expect(taskOf(s, "A").attempt).toBe(4);
  });

  it("31. a waiting-retry task consumes no concurrency and no progress", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", {
          behavior: "fail-once",
          durationTicks: 1,
          retryPolicy: retry(2, 3, 1, 5),
        }),
        task("B", "B", { durationTicks: 1 }),
      ],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    // tick1: A starts (natural order). tick2: A fails -> waiting-retry, nextRetry=5.
    advanceWorkflowTick(s, "t1");
    advanceWorkflowTick(s, "t2");
    expect(taskOf(s, "A").status).toBe("waiting-retry");
    // A's waiting-retry frees the slot: B starts on tick2, right after A failed.
    expect(taskOf(s, "B").status).toBe("running");
    // A must not gain progress while waiting for its retry
    const retryEvent = s.events.find((e) => e.type === "TASK_RETRY_SCHEDULED" && e.taskId === "A")!;
    expect(payloadOf(retryEvent).nextRetryTick).toBe(5);
    const progressAtFail = taskOf(s, "A").progressTicks;
    // B finishes tick3 (duration 1); A stays in waiting-retry without progress
    advanceWorkflowTick(s, "t3");
    expect(taskOf(s, "B").status).toBe("succeeded");
    expect(taskOf(s, "A").status).toBe("waiting-retry");
    expect(taskOf(s, "A").progressTicks).toBe(progressAtFail);
    runToEnd(s);
    expect(statusOf(s, "A")).toBe("succeeded");
  });

  it("32. maxAttempts reached produces a final failure", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", {
        behavior: "always-fail",
        durationTicks: 1,
        retryPolicy: retry(2, 1, 1, 5),
      })],
      { maxConcurrency: 1, failurePolicy: "stop" },
    );
    const s = runToEnd(freshSession(w));
    expect(statusOf(s, "A")).toBe("failed");
    expect(taskOf(s, "A").attempt).toBe(2);
    expect(s.events.filter((e) => e.type === "TASK_FAILED" && e.taskId === "A")).toHaveLength(1);
  });
});
