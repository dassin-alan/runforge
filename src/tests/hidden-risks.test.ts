import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  advanceWorkflowTick,
  buildRunForgeFile,
  calculateBackoff,
  cancelWorkflow,
  createWorkflowSession,
  exportRunForgeFile,
  importRunForgeFile,
  pauseWorkflow,
  replayWorkflowEvents,
  restoreWorkflow,
  resumeWorkflow,
  simulateCrash,
  startWorkflow,
  task,
  tryAcquireLocks,
  validateRunForgeFile,
  validateWorkflowGraph,
  wf,
} from "../index.js";
import { freshSession, runToEnd, statusOf, taskOf } from "./helpers.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const EVIDENCE = join(__dirname, "..", "..", "EVIDENCE");

const retry = (
  maxAttempts: number,
  initialBackoffTicks: number,
  multiplier = 1,
  maxBackoffTicks = 10,
) => ({ maxAttempts, initialBackoffTicks, multiplier, maxBackoffTicks });

type CheckResult = {
  id: number;
  name: string;
  pass: boolean;
  detail: string;
};

describe("Active counter-examples (hidden risk review)", () => {
  it("runs all 25 counter-examples and writes the review report", () => {
    const results: CheckResult[] = [];
    const record = (name: string, fn: () => void) => {
      try {
        fn();
        results.push({ id: results.length + 1, name, pass: true, detail: "OK" });
      } catch (err) {
        results.push({
          id: results.length + 1,
          name,
          pass: false,
          detail: String(err),
        });
      }
    };

    // 1. duplicate tick command advances exactly once
    record("Duplicate tick command", () => {
      const s = freshSession(wf("w", "W", [task("A", "A", { durationTicks: 1 })], { maxConcurrency: 1, failurePolicy: "continue-independent" }));
      startWorkflow(s, "start");
      advanceWorkflowTick(s, "dup-tick");
      const r2 = advanceWorkflowTick(s, "dup-tick");
      expect(r2.fromCache).toBe(true);
      expect(s.engine.runtime.currentTick).toBe(1);
      expect(s.events.filter((e) => e.type === "TICK_ADVANCED")).toHaveLength(1);
    });

    // 2. same command id twice never double-executes
    record("Same command ID twice", () => {
      const s = freshSession(wf("w", "W", [task("A", "A", { durationTicks: 1 })], { maxConcurrency: 1, failurePolicy: "continue-independent" }));
      startWorkflow(s, "cmd-x");
      const r2 = startWorkflow(s, "cmd-x");
      expect(r2.fromCache).toBe(true);
      expect(s.events.filter((e) => e.type === "WORKFLOW_STARTED")).toHaveLength(1);
    });

    // 3. cycle length 5 returns the full path
    record("Cycle length 5", () => {
      const w = wf(
        "w",
        "W",
        [
          { ...task("A", "A", { dependsOn: ["B"] }), dependsOn: ["B"] },
          { ...task("B", "B", { dependsOn: ["C"] }), dependsOn: ["C"] },
          { ...task("C", "C", { dependsOn: ["D"] }), dependsOn: ["D"] },
          { ...task("D", "D", { dependsOn: ["E"] }), dependsOn: ["E"] },
          { ...task("E", "E", { dependsOn: ["A"] }), dependsOn: ["A"] },
        ],
      );
      const r = validateWorkflowGraph(w);
      expect(r.ok).toBe(false);
      expect(r.cyclePath).toEqual(["A", "B", "C", "D", "E", "A"]);
    });

    // 4. failed dependency blocks successors (never starts them)
    record("Failed dependency", () => {
      const s = runToEnd(
        freshSession(
          wf("w", "W", [
            task("A", "A", { behavior: "always-fail", durationTicks: 1 }),
            task("B", "B", { dependsOn: ["A"], durationTicks: 2 }),
          ], { maxConcurrency: 2, failurePolicy: "continue-independent" }),
        ),
      );
      expect(statusOf(s, "A")).toBe("failed");
      expect(statusOf(s, "B")).toBe("blocked");
      expect(s.events.some((e) => e.type === "TASK_STARTED" && e.taskId === "B")).toBe(false);
    });

    // 5. multi-lock atomic failure never leaves partial locks
    record("Lock A+B atomic failure", () => {
      const w = wf("w", "W", [
        task("A", "A", { resourceLocks: ["gpu", "db"] }),
        task("B", "B", { resourceLocks: ["gpu"] }),
      ]);
      const engine = createWorkflowSession(w).engine;
      expect(tryAcquireLocks(engine, "B", w.tasks)).toBe(true);
      expect(tryAcquireLocks(engine, "A", w.tasks)).toBe(false);
      expect(engine.runtime.activeLocks["db"]).toBeUndefined();
      expect(engine.runtime.activeLocks["gpu"]).toBe("B");
    });

    // 6. cancel releases every lock
    record("Cancel releases lock", () => {
      const s = freshSession(
        wf("w", "W", [task("A", "A", { resourceLocks: ["gpu", "db"], durationTicks: 8 })], { maxConcurrency: 1, failurePolicy: "continue-independent" }),
      );
      startWorkflow(s, "start");
      advanceWorkflowTick(s, "t1");
      cancelWorkflow(s, "cancel");
      expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
    });

    // 7. timeout releases lock
    record("Timeout releases lock", () => {
      const s = runToEnd(
        freshSession(
          wf("w", "W", [
            task("A", "A", { resourceLocks: ["gpu"], durationTicks: 5, timeoutTicks: 2, retryPolicy: retry(1, 0) }),
          ], { maxConcurrency: 1, failurePolicy: "stop" }),
        ),
      );
      expect(statusOf(s, "A")).toBe("failed");
      expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
    });

    // 8. pause during retry freezes the retry clock
    record("Pause during retry", () => {
      const s = freshSession(
        wf("w", "W", [task("A", "A", { behavior: "fail-once", durationTicks: 1, retryPolicy: retry(2, 2) })], { maxConcurrency: 1, failurePolicy: "continue-independent" }),
      );
      startWorkflow(s, "start");
      advanceWorkflowTick(s, "t1");
      advanceWorkflowTick(s, "t2"); // A waiting-retry nextRetry=4
      pauseWorkflow(s, "pause");
      advanceWorkflowTick(s, "p1");
      advanceWorkflowTick(s, "p2");
      expect(taskOf(s, "A").status).toBe("waiting-retry");
      expect(taskOf(s, "A").nextRetryTick).toBe(4);
      resumeWorkflow(s, "resume");
      advanceWorkflowTick(s, "t3");
      advanceWorkflowTick(s, "t4");
      expect(taskOf(s, "A").status).toBe("running");
    });

    // 9. pause during running freezes progress
    record("Pause during running", () => {
      const s = freshSession(
        wf("w", "W", [task("A", "A", { durationTicks: 6 })], { maxConcurrency: 1, failurePolicy: "continue-independent" }),
      );
      startWorkflow(s, "start");
      advanceWorkflowTick(s, "t1");
      advanceWorkflowTick(s, "t2");
      pauseWorkflow(s, "pause");
      const before = taskOf(s, "A").progressTicks;
      advanceWorkflowTick(s, "p1");
      expect(taskOf(s, "A").progressTicks).toBe(before);
    });

    // 10. maxConcurrency=1 serializes
    record("maxConcurrency=1", () => {
      const s = runToEnd(
        freshSession(
          wf("w", "W", [task("A", "A", { durationTicks: 1 }), task("B", "B", { durationTicks: 1 })], { maxConcurrency: 1, failurePolicy: "continue-independent" }),
        ),
      );
      expect(s.engine.metrics.maxConcurrentObserved).toBe(1);
    });

    // 11. maxConcurrency=8 starts all in the first tick
    record("maxConcurrency=8", () => {
      const s = runToEnd(
        freshSession(
          wf(
            "w",
            "W",
            [1, 2, 3, 4, 5, 6, 7, 8].map((i) => task(`T${i}`, `T${i}`, { durationTicks: 1 })),
            { maxConcurrency: 8, failurePolicy: "continue-independent" },
          ),
        ),
      );
      expect(s.engine.metrics.maxConcurrentObserved).toBe(8);
    });

    // 12. retry backoff is capped
    record("Retry max backoff", () => {
      const p = retry(5, 2, 2, 5);
      expect(calculateBackoff(1, p)).toBe(2);
      expect(calculateBackoff(2, p)).toBe(4);
      expect(calculateBackoff(3, p)).toBe(5);
      expect(calculateBackoff(4, p)).toBe(5);
    });

    // 13. compensation reverse completion order
    record("Compensation reverse completion", () => {
      const s = runToEnd(
        freshSession(
          wf("w", "W", [
            task("A", "A", { durationTicks: 1, compensationTaskId: "undo-A" }),
            task("B", "B", { dependsOn: ["A"], durationTicks: 1, compensationTaskId: "undo-B" }),
            task("C", "C", { dependsOn: ["B"], behavior: "always-fail", durationTicks: 1 }),
            task("undo-A", "undo-A", { durationTicks: 1 }),
            task("undo-B", "undo-B", { durationTicks: 1 }),
          ], { maxConcurrency: 1, failurePolicy: "compensate" }),
        ),
      );
      const b = s.events.find((e) => e.type === "COMPENSATION_SUCCEEDED" && e.taskId === "undo-B")!;
      const a = s.events.find((e) => e.type === "COMPENSATION_SUCCEEDED" && e.taskId === "undo-A")!;
      expect(b.sequence).toBeLessThan(a.sequence);
    });

    // 14. compensation task retries
    record("Compensation retry", () => {
      const s = runToEnd(
        freshSession(
          wf("w", "W", [
            task("A", "A", { durationTicks: 1, compensationTaskId: "undo-A" }),
            task("C", "C", { dependsOn: ["A"], behavior: "always-fail", durationTicks: 1 }),
            task("undo-A", "undo-A", { behavior: "fail-once", durationTicks: 1, retryPolicy: retry(2, 1) }),
          ], { maxConcurrency: 1, failurePolicy: "compensate" }),
        ),
      );
      expect(taskOf(s, "undo-A").attempt).toBe(2);
      expect(statusOf(s, "undo-A")).toBe("compensated");
    });

    // 15. compensation failure fails the workflow
    record("Compensation failure", () => {
      const s = runToEnd(
        freshSession(
          wf("w", "W", [
            task("A", "A", { durationTicks: 1, compensationTaskId: "undo-A" }),
            task("C", "C", { dependsOn: ["A"], behavior: "always-fail", durationTicks: 1 }),
            task("undo-A", "undo-A", { behavior: "always-fail", durationTicks: 1, retryPolicy: retry(1, 0) }),
          ], { maxConcurrency: 1, failurePolicy: "compensate" }),
        ),
      );
      expect(s.engine.runtime.status).toBe("failed");
      expect(s.events.some((e) => e.type === "WORKFLOW_COMPENSATED")).toBe(false);
    });

    // 16. snapshot auto-created at event 25
    record("Snapshot at 25", () => {
      const s = freshSession(
        wf("w", "W", [1, 2, 3, 4, 5].map((i) => task(`S${i}`, `S${i}`, { durationTicks: 3, dependsOn: i === 1 ? [] : [`S${i - 1}`] })), { maxConcurrency: 1, failurePolicy: "continue-independent" }),
      );
      startWorkflow(s, "start");
      for (let i = 0; i < 9; i++) advanceWorkflowTick(s, `t${i}`);
      expect(s.snapshots[0]!.eventSequence).toBe(25);
    });

    // 17. snapshot auto-created at event 50
    record("Snapshot at 50", () => {
      const s = freshSession(
        wf("w", "W", [1, 2, 3, 4, 5, 6, 7].map((i) => task(`S${i}`, `S${i}`, { durationTicks: 3, dependsOn: i === 1 ? [] : [`S${i - 1}`] })), { maxConcurrency: 1, failurePolicy: "continue-independent" }),
      );
      startWorkflow(s, "start");
      for (let i = 0; i < 18; i++) advanceWorkflowTick(s, `t${i}`);
      expect(s.snapshots.length).toBeGreaterThanOrEqual(2);
      expect(s.snapshots[1]!.eventSequence).toBe(50);
    });

    // 18. corrupt newest snapshot -> falls back to older
    record("Corrupt newest snapshot", () => {
      const w = wf("w", "W", [1, 2, 3, 4, 5, 6, 7].map((i) => task(`S${i}`, `S${i}`, { durationTicks: 3, dependsOn: i === 1 ? [] : [`S${i - 1}`] })), { maxConcurrency: 1, failurePolicy: "continue-independent" });
      const s = runToEnd(freshSession(w));
      const newest = [...s.snapshots].sort((a, b) => a.eventSequence - b.eventSequence).pop()!;
      const idx = s.snapshots.indexOf(newest);
      s.snapshots[idx] = { ...newest, checksum: "0".repeat(16) };
      const preCrash = structuredClone(s.engine.runtime);
      simulateCrash(s);
      const r = restoreWorkflow(s, "r");
      expect((r.payload as { snapshotEventSequence: number | null }).snapshotEventSequence).toBeLessThan(newest.eventSequence);
      expect(JSON.stringify(s.engine.runtime.tasks)).toBe(JSON.stringify(preCrash.tasks));
    });

    // 19. corrupt all snapshots -> full replay
    record("Corrupt all snapshots", () => {
      const w = wf("w", "W", [1, 2, 3, 4, 5, 6, 7].map((i) => task(`S${i}`, `S${i}`, { durationTicks: 3, dependsOn: i === 1 ? [] : [`S${i - 1}`] })), { maxConcurrency: 1, failurePolicy: "continue-independent" });
      const s = runToEnd(freshSession(w));
      for (let i = 0; i < s.snapshots.length; i++) {
        s.snapshots[i] = { ...s.snapshots[i]!, checksum: "0".repeat(16) };
      }
      const preCrash = structuredClone(s.engine.runtime);
      simulateCrash(s);
      const r = restoreWorkflow(s, "r");
      expect((r.payload as { source: string }).source).toBe("full-replay");
      expect(JSON.stringify(s.engine.runtime.tasks)).toBe(JSON.stringify(preCrash.tasks));
    });

    // 20. event replay equality
    record("Event replay equality", () => {
      const w = wf("w", "W", [task("A", "A", { behavior: "fail-once", durationTicks: 1, retryPolicy: retry(2, 1) })], { maxConcurrency: 1, failurePolicy: "continue-independent" });
      const s = runToEnd(freshSession(w));
      const e1 = replayWorkflowEvents(w, s.events);
      const e2 = replayWorkflowEvents(w, s.events);
      expect(e1).toEqual(e2);
      expect(e1.runtime.tasks).toEqual(s.engine.runtime.tasks);
      expect(s.events).toHaveLength(s.events.length);
    });

    // 21. unknown import is rejected without throwing
    record("Unknown import", () => {
      const s = freshSession(wf("w", "W", [task("A", "A", { durationTicks: 1 })], { maxConcurrency: 1, failurePolicy: "continue-independent" }));
      const bads: unknown[] = [undefined, null, 42, "x", [], {}, { schemaVersion: "1.0" }];
      for (const bad of bads) {
        const r = importRunForgeFile(s, bad);
        expect(r.ok).toBe(false);
      }
      expect(() => validateRunForgeFile(() => 1 as unknown)).not.toThrow();
    });

    // 22. null event rejected
    record("Null event", () => {
      const s = runToEnd(freshSession(wf("w", "W", [task("A", "A", { durationTicks: 1 })], { maxConcurrency: 1, failurePolicy: "continue-independent" })));
      const file = exportRunForgeFile(s) as unknown as Record<string, unknown[]>;
      (file.events as unknown[])[1] = null;
      const r = validateRunForgeFile(file);
      expect(r.ok).toBe(false);
      expect(r.errors.some((e) => e.includes("null event"))).toBe(true);
    });

    // 23. duplicate eventId rejected
    record("Duplicate eventId", () => {
      const s = runToEnd(freshSession(wf("w", "W", [task("A", "A", { durationTicks: 1 })], { maxConcurrency: 1, failurePolicy: "continue-independent" })));
      const file = exportRunForgeFile(s) as unknown as { events: { eventId: string }[] };
      file.events[1]!.eventId = file.events[0]!.eventId;
      const r = validateRunForgeFile(file);
      expect(r.ok).toBe(false);
      expect(r.errors.some((e) => e.includes("duplicated"))).toBe(true);
    });

    // 24. cycle in imported definition rejected
    record("Import cycle", () => {
      const file = buildRunForgeFile(freshSession(wf("w", "W", [task("A", "A", { durationTicks: 1 })], { maxConcurrency: 1, failurePolicy: "continue-independent" })));
      file.definition.tasks[0]!.dependsOn = ["A"];
      const s = freshSession(wf("w", "W", [task("A", "A", { durationTicks: 1 })], { maxConcurrency: 1, failurePolicy: "continue-independent" }));
      const r = importRunForgeFile(s, file);
      expect(r.ok).toBe(false);
      expect(r.error).toContain("cycle");
    });

    // 25. failed import keeps current workflow
    record("Failed import keeps current workflow", () => {
      const w = wf("w", "W", [task("A", "A", { durationTicks: 1 }), task("B", "B", { dependsOn: ["A"], durationTicks: 1 })], { maxConcurrency: 2, failurePolicy: "continue-independent" });
      const s = runToEnd(freshSession(w));
      const eventsBefore = JSON.stringify(s.events);
      const runtimeBefore = JSON.stringify(s.engine.runtime);
      // deep clone so the mutation cannot alias back into the live session
      const bad = structuredClone(exportRunForgeFile(s));
      (bad.events as unknown as { sequence: number }[])[0]!.sequence = 99;
      const r = importRunForgeFile(s, bad, "import-x");
      expect(r.ok).toBe(false);
      expect(JSON.stringify(s.events)).toBe(eventsBefore);
      expect(JSON.stringify(s.engine.runtime)).toBe(runtimeBefore);
    });

    const allPass = results.every((r) => r.pass);
    writeFileSync(
      join(EVIDENCE, "hidden-risk-review.md"),
      [
        "# Hidden Risk Review — 25 Active Counter-Examples",
        "",
        `Agent: OpenCode / DeepSeek V4 Flash`,
        `Submission: opencode-deepseek-v4flash-runforge`,
        `Run at: ${new Date().toISOString()}`,
        `Result: ${allPass ? "ALL PASS" : "FAILURES PRESENT"}`,
        "",
        "| # | Counter-example | Result |",
        "|---|---|---|",
        ...results.map(
          (r) => `| ${r.id} | ${r.name} | ${r.pass ? "PASS" : "FAIL"} |`,
        ),
        "",
        ...results.filter((r) => !r.pass).map((r) => `### FAIL: ${r.name}\n\n${r.detail}\n`),
        "",
      ].join("\n"),
      "utf8",
    );
    expect(allPass).toBe(true);
  });
});
