import { describe, expect, it } from "vitest";
import {
  advanceWorkflowTick,
  createWorkflowSnapshot,
  isValidSnapshot,
  replayWorkflowEvents,
  restoreWorkflow,
  simulateCrash,
  startWorkflow,
  task,
  wf,
} from "../index.js";
import { freshSession, runtimeStateEquals, runToEnd } from "./helpers.js";

function crashScenario() {
  return wf(
    "crash",
    "Crash",
    [1, 2, 3, 4, 5, 6, 7].map((i) =>
      task(`S${i}`, `Stage ${i}`, {
        durationTicks: 3,
        dependsOn: i === 1 ? [] : [`S${i - 1}`],
      }),
    ),
    { maxConcurrency: 1, failurePolicy: "continue-independent" },
  );
}

describe("Snapshot & Recovery", () => {
  it("50. a snapshot is auto-created at event 25", () => {
    const s = freshSession(crashScenario());
    startWorkflow(s, "start");
    for (let i = 0; i < 9; i++) advanceWorkflowTick(s, `t${i}`);
    expect(s.events.length).toBeGreaterThanOrEqual(25);
    expect(s.snapshots.length).toBe(1);
    expect(s.snapshots[0]!.eventSequence).toBe(25);
  });

  it("51. a second snapshot is auto-created at event 50", () => {
    const s = freshSession(crashScenario());
    startWorkflow(s, "start");
    for (let i = 0; i < 18; i++) advanceWorkflowTick(s, `t${i}`);
    expect(s.events.length).toBeGreaterThanOrEqual(50);
    expect(s.snapshots.length).toBeGreaterThanOrEqual(2);
  });

  it("52. restore reproduces the exact pre-crash state", () => {
    const w = crashScenario();
    const s = runToEnd(freshSession(w));
    expect(s.events.length).toBeGreaterThanOrEqual(60);
    expect(s.snapshots.length).toBeGreaterThanOrEqual(2);
    const preCrash = structuredClone(s.engine.runtime);
    simulateCrash(s);
    expect(s.crashed).toBe(true);
    expect(Object.keys(s.engine.runtime.activeLocks)).toHaveLength(0);
    const r = restoreWorkflow(s, "restore-1");
    expect(r.ok).toBe(true);
    expect((r.payload as { source: string }).source).toBe("snapshot");
    expect(s.crashed).toBe(false);
    // The event sequence grows by one (the RECOVERY_COMPLETED event), every
    // other state field is byte-for-byte identical.
    expect(s.engine.runtime.eventSequence).toBe(preCrash.eventSequence + 1);
    expect(runtimeStateEquals(s.engine.runtime, preCrash)).toBe(true);
  });

  it("53. a checksum mismatch makes a snapshot invalid", () => {
    const w = crashScenario();
    const s = freshSession(w);
    startWorkflow(s, "start");
    for (let i = 0; i < 9; i++) advanceWorkflowTick(s, `t${i}`);
    const snap = s.snapshots[0]!;
    expect(isValidSnapshot(snap)).toBe(true);
    const corrupted = { ...snap, checksum: "0".repeat(16) };
    expect(isValidSnapshot(corrupted)).toBe(false);
    // changing any covered field also breaks the checksum
    const corrupted2 = structuredClone(snap);
    corrupted2.runtime.currentTick += 1;
    expect(isValidSnapshot(corrupted2)).toBe(false);
    const corrupted3 = structuredClone(snap);
    corrupted3.processedCommandIds.push("hacked");
    expect(isValidSnapshot(corrupted3)).toBe(false);
  });

  it("54. a corrupt newest snapshot falls back to an older snapshot", () => {
    const w = crashScenario();
    const s = runToEnd(freshSession(w));
    const snapshots = [...s.snapshots].sort((a, b) => a.eventSequence - b.eventSequence);
    expect(snapshots.length).toBeGreaterThanOrEqual(2);
    const newest = snapshots[snapshots.length - 1]!;
    const index = s.snapshots.indexOf(newest);
    s.snapshots[index] = { ...newest, checksum: "0".repeat(16) };
    const preCrash = structuredClone(s.engine.runtime);
    simulateCrash(s);
    const r = restoreWorkflow(s, "restore-2");
    expect(r.ok).toBe(true);
    const payload = r.payload as { source: string; snapshotEventSequence: number | null };
    expect(payload.source).toBe("snapshot");
    // fell back to the older (valid) snapshot, not the corrupt newest
    expect(payload.snapshotEventSequence).toBeLessThan(newest.eventSequence);
    expect(runtimeStateEquals(s.engine.runtime, preCrash)).toBe(true);
  });

  it("55. corrupt all snapshots falls back to full event replay", () => {
    const w = crashScenario();
    const s = runToEnd(freshSession(w));
    for (let i = 0; i < s.snapshots.length; i++) {
      s.snapshots[i] = { ...s.snapshots[i]!, checksum: "0".repeat(16) };
    }
    const preCrash = structuredClone(s.engine.runtime);
    simulateCrash(s);
    const r = restoreWorkflow(s, "restore-3");
    expect(r.ok).toBe(true);
    const payload = r.payload as { source: string };
    expect(payload.source).toBe("full-replay");
    expect(runtimeStateEquals(s.engine.runtime, preCrash)).toBe(true);
  });

  it("56. processedCommandIds are restored", () => {
    const w = crashScenario();
    const s = freshSession(w);
    startWorkflow(s, "start-a");
    for (let i = 0; i < 10; i++) advanceWorkflowTick(s, `tick-${i}`);
    const processedBefore = [...s.engine.processedCommandIds];
    expect(processedBefore.length).toBeGreaterThan(0);
    simulateCrash(s);
    restoreWorkflow(s, "restore-4");
    for (const id of processedBefore) {
      expect(s.engine.processedCommandIds).toContain(id);
    }
    // re-sending a processed command must return from cache, no re-execution
    const r = advanceWorkflowTick(s, "tick-3");
    expect(r.fromCache).toBe(true);
    const tickEvents = s.events.filter((e) => e.type === "TICK_ADVANCED" && e.payload && (e.payload as { commandId?: string }).commandId === "tick-3");
    expect(tickEvents).toHaveLength(1);
  });

  it("57. createWorkflowSnapshot produces a valid checksummed snapshot", () => {
    const w = wf(
      "w",
      "W",
      [task("A", "A", { durationTicks: 1, resourceLocks: ["r"] })],
      { maxConcurrency: 1, failurePolicy: "continue-independent" },
    );
    const s = freshSession(w);
    startWorkflow(s, "start");
    advanceWorkflowTick(s, "t1");
    const snap = createWorkflowSnapshot(s);
    expect(isValidSnapshot(snap)).toBe(true);
    expect(snap.processedCommandIds).toContain("start");
    expect(snap.engine.processedCommandIds).toContain("start");
    expect(s.engine.runtime.snapshotCount).toBe(1);
  });

  it("58. replay after restore continues deterministically", () => {
    const w = crashScenario();
    const s = runToEnd(freshSession(w));
    const preCrash = structuredClone(s.engine.runtime);
    const state1 = replayWorkflowEvents(w, s.events);
    const state2 = replayWorkflowEvents(w, s.events);
    expect(state1).toEqual(state2);
    simulateCrash(s);
    restoreWorkflow(s, "restore-5");
    expect(runtimeStateEquals(s.engine.runtime, preCrash)).toBe(true);
  });
});
