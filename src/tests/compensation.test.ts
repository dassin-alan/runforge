import { describe, expect, it } from "vitest";
import { task, wf } from "../index.js";
import { freshSession, runToEnd, statusOf, taskOf } from "./helpers.js";

const retry = (
  maxAttempts: number,
  initialBackoffTicks: number,
) => ({ maxAttempts, initialBackoffTicks, multiplier: 1, maxBackoffTicks: 10 });

describe("Compensation", () => {
  it("39. compensation runs in reverse completion order (undo-B before undo-A)", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1, compensationTaskId: "undo-A" }),
        task("B", "B", { dependsOn: ["A"], durationTicks: 1, compensationTaskId: "undo-B" }),
        task("C", "C", { dependsOn: ["B"], behavior: "always-fail", durationTicks: 1 }),
        task("undo-A", "undo-A", { durationTicks: 1 }),
        task("undo-B", "undo-B", { durationTicks: 1 }),
      ],
      { maxConcurrency: 1, failurePolicy: "compensate" },
    );
    const s = runToEnd(freshSession(w));
    expect(s.engine.runtime.status).toBe("compensated");
    expect(statusOf(s, "undo-A")).toBe("compensated");
    expect(statusOf(s, "undo-B")).toBe("compensated");
    const bComp = s.events.find((e) => e.type === "COMPENSATION_SUCCEEDED" && e.taskId === "undo-B")!;
    const aComp = s.events.find((e) => e.type === "COMPENSATION_SUCCEEDED" && e.taskId === "undo-A")!;
    expect(bComp.sequence).toBeLessThan(aComp.sequence);
    expect(bComp.tick).toBe(5);
    expect(aComp.tick).toBe(6);
  });

  it("40. only succeeded tasks are compensated", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1, compensationTaskId: "undo-A" }),
        task("C", "C", { behavior: "always-fail", durationTicks: 1, compensationTaskId: "undo-C" }),
        task("undo-A", "undo-A", { durationTicks: 1 }),
        task("undo-C", "undo-C", { durationTicks: 1 }),
      ],
      { maxConcurrency: 1, failurePolicy: "compensate" },
    );
    const s = runToEnd(freshSession(w));
    expect(statusOf(s, "undo-A")).toBe("compensated");
    // C failed, so undo-C must never run
    expect(statusOf(s, "undo-C")).toBe("pending");
    expect(s.events.some((e) => e.type === "COMPENSATION_STARTED" && e.taskId === "undo-C")).toBe(false);
  });

  it("41. tasks without a compensationTaskId are simply not compensated", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1 }),
        task("C", "C", { dependsOn: ["A"], behavior: "always-fail", durationTicks: 1 }),
      ],
      { maxConcurrency: 1, failurePolicy: "compensate" },
    );
    const s = runToEnd(freshSession(w));
    expect(s.engine.runtime.status).toBe("compensated");
    expect(statusOf(s, "A")).toBe("succeeded");
    expect(statusOf(s, "C")).toBe("failed");
    expect(s.events.filter((e) => e.type === "COMPENSATION_STARTED")).toHaveLength(0);
  });

  it("42. compensation tasks respect their retry policy", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1, compensationTaskId: "undo-A" }),
        task("C", "C", { dependsOn: ["A"], behavior: "always-fail", durationTicks: 1 }),
        task("undo-A", "undo-A", {
          behavior: "fail-once",
          durationTicks: 1,
          retryPolicy: retry(2, 1),
        }),
      ],
      { maxConcurrency: 1, failurePolicy: "compensate" },
    );
    const s = runToEnd(freshSession(w));
    expect(s.engine.runtime.status).toBe("compensated");
    expect(statusOf(s, "undo-A")).toBe("compensated");
    expect(taskOf(s, "undo-A").attempt).toBe(2);
  });

  it("43. compensation failure fails the workflow with a reason", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1, compensationTaskId: "undo-A" }),
        task("C", "C", { dependsOn: ["A"], behavior: "always-fail", durationTicks: 1 }),
        task("undo-A", "undo-A", {
          behavior: "always-fail",
          durationTicks: 1,
          retryPolicy: retry(1, 0),
        }),
      ],
      { maxConcurrency: 1, failurePolicy: "compensate" },
    );
    const s = runToEnd(freshSession(w));
    expect(s.engine.runtime.status).toBe("failed");
    expect(statusOf(s, "undo-A")).toBe("failed");
    const failed = s.events.find((e) => e.type === "COMPENSATION_FAILED" && e.taskId === "undo-A")!;
    expect(failed).toBeDefined();
    const wfFailed = s.events.find((e) => e.type === "WORKFLOW_FAILED")!;
    expect(wfFailed).toBeDefined();
    // workflow must not pretend to be compensated
    expect(s.events.some((e) => e.type === "WORKFLOW_COMPENSATED")).toBe(false);
  });

  it("44. compensation tasks acquire resource locks and release them", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1, compensationTaskId: "undo-A" }),
        task("B", "B", { resourceLocks: ["gpu"], durationTicks: 1 }),
        task("C", "C", { dependsOn: ["B"], behavior: "always-fail", durationTicks: 1 }),
        task("undo-A", "undo-A", { resourceLocks: ["gpu"], durationTicks: 1 }),
      ],
      { maxConcurrency: 1, failurePolicy: "compensate" },
    );
    const s = runToEnd(freshSession(w));
    expect(statusOf(s, "undo-A")).toBe("compensated");
    const acquired = s.events.filter((e) => e.type === "LOCK_ACQUIRED" && e.taskId === "undo-A");
    const released = s.events.filter((e) => e.type === "LOCK_RELEASED" && e.taskId === "undo-A");
    expect(acquired).toHaveLength(1);
    expect(released).toHaveLength(1);
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
  });

  it("45. compensation obeys maxConcurrency", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1, compensationTaskId: "undo-A" }),
        task("B", "B", { durationTicks: 1, compensationTaskId: "undo-B" }),
        task("C", "C", { dependsOn: ["A", "B"], behavior: "always-fail", durationTicks: 1 }),
        task("undo-A", "undo-A", { durationTicks: 2 }),
        task("undo-B", "undo-B", { durationTicks: 2 }),
      ],
      { maxConcurrency: 1, failurePolicy: "compensate" },
    );
    const s = runToEnd(freshSession(w));
    expect(s.engine.runtime.status).toBe("compensated");
    const starts = s.events
      .filter((e) => e.type === "COMPENSATION_STARTED")
      .map((e) => ({ task: e.taskId, tick: e.tick }));
    expect(starts).toEqual([
      { task: "undo-B", tick: 4 },
      { task: "undo-A", tick: 6 },
    ]);
  });
});
