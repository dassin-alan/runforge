import { describe, expect, it } from "vitest";
import {
  buildRunForgeFile,
  exportRunForgeFile,
  importRunForgeFile,
  task,
  validateRunForgeFile,
  wf,
} from "../index.js";
import { freshSession, runToEnd, taskOf } from "./helpers.js";

function validFile() {
  const w = wf(
    "w",
    "W",
    [1, 2, 3, 4, 5].map((i) =>
      task(`T${i}`, `Stage ${i}`, {
        durationTicks: 3,
        dependsOn: i === 1 ? [] : [`T${i - 1}`],
      }),
    ),
    { maxConcurrency: 1, failurePolicy: "continue-independent" },
  );
  const s = runToEnd(freshSession(w));
  expect(s.snapshots.length).toBeGreaterThan(0);
  return exportRunForgeFile(s);
}

describe("RunForge File Validator", () => {
  it("57. a valid file validates ok", () => {
    const file = validFile();
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(true);
    expect(r.errors).toEqual([]);
  });

  it("58. null input is rejected without throwing", () => {
    const r = validateRunForgeFile(null);
    expect(r.ok).toBe(false);
    expect(r.errors.length).toBeGreaterThan(0);
  });

  it("59. wrong schemaVersion is rejected", () => {
    const file = validFile() as unknown as Record<string, unknown>;
    file.schemaVersion = "2.0";
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('schemaVersion'))).toBe(true);
  });

  it("60. duplicate task id is rejected", () => {
    const file = validFile();
    file.definition.tasks[1]!.id = "T1";
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes('duplicate task id "T1"'))).toBe(true);
  });

  it("61. a cycle is rejected with its full path", () => {
    const file = validFile();
    file.definition.tasks[0]!.dependsOn = ["T5"];
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes("cycle"))).toBe(true);
  });

  it("62. bad duration is rejected", () => {
    const file = validFile();
    file.definition.tasks[0]!.durationTicks = 21;
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes("durationTicks"))).toBe(true);
  });

  it("63. bad retry policy is rejected", () => {
    const file = validFile();
    file.definition.tasks[0]!.retryPolicy.maxAttempts = 6;
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes("maxAttempts"))).toBe(true);
  });

  it("64. bad compensation reference is rejected", () => {
    const file = validFile();
    file.definition.tasks[0]!.compensationTaskId = "ghost";
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes("compensation"))).toBe(true);
  });

  it("65. null event entries are rejected", () => {
    const file = validFile();
    (file.events as unknown as (unknown)[])[2] = null;
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes("null event"))).toBe(true);
  });

  it("66. duplicate event ids are rejected", () => {
    const file = validFile();
    file.events[2]!.eventId = file.events[1]!.eventId;
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes("duplicated"))).toBe(true);
  });

  it("67. broken event sequence is rejected", () => {
    const file = validFile();
    file.events[2]!.sequence = file.events[1]!.sequence;
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes("strictly increasing"))).toBe(true);
  });

  it("68. a broken snapshot checksum is rejected", () => {
    const file = validFile();
    if (file.snapshots.length > 0) {
      file.snapshots[0]!.checksum = "0".repeat(16);
      const r = validateRunForgeFile(file);
      expect(r.ok).toBe(false);
      expect(r.errors.some((e) => e.includes("checksum mismatch"))).toBe(true);
    } else {
      // file had no snapshots; craft one with a bad checksum
      const s = runToEnd(freshSession(file.definition));
      const f2 = exportRunForgeFile(s);
      f2.snapshots[0]!.checksum = "0".repeat(16);
      const r = validateRunForgeFile(f2);
      expect(r.ok).toBe(false);
      expect(r.errors.some((e) => e.includes("checksum mismatch"))).toBe(true);
    }
  });

  it("69. unknown inputs never throw", () => {
    const inputs: unknown[] = [
      undefined,
      null,
      42,
      "hello",
      [],
      {},
      { schemaVersion: 5 },
      { schemaVersion: "1.0", definition: {}, events: [], snapshots: [], settings: {} },
      { schemaVersion: "1.0", definition: { tasks: [{ id: 1 }] }, events: "x", snapshots: 5, settings: null },
      { schemaVersion: "1.0", definition: { tasks: [] }, events: [{ eventId: 1 }], snapshots: [{}], settings: {} },
      (() => {
        const f = validFile();
        (f.events as unknown as unknown[]).push({});
        return f;
      })(),
      (() => {
        const f = validFile();
        f.definition.tasks[0]!.resourceLocks = [1 as unknown as string];
        return f;
      })(),
    ];
    for (const input of inputs) {
      expect(() => validateRunForgeFile(input)).not.toThrow();
      const r = validateRunForgeFile(input);
      expect(typeof r.ok).toBe("boolean");
      expect(Array.isArray(r.errors)).toBe(true);
    }
  });

  it("70. buildRunForgeFile round-trips through validation", () => {
    const w = wf("w", "W", [task("A", "A", { durationTicks: 1 })], {
      maxConcurrency: 1,
      failurePolicy: "continue-independent",
    });
    const s = runToEnd(freshSession(w));
    const file = buildRunForgeFile(s);
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(true);
  });

  it("71. a failed import leaves the current workflow completely untouched", () => {
    const w = wf(
      "w",
      "W",
      [
        task("A", "A", { durationTicks: 1 }),
        task("B", "B", { dependsOn: ["A"], durationTicks: 1 }),
      ],
      { maxConcurrency: 2, failurePolicy: "continue-independent" },
    );
    const s = runToEnd(freshSession(w));
    const eventsBefore = JSON.stringify(s.events);
    const snapshotsBefore = JSON.stringify(s.snapshots);
    const runtimeBefore = JSON.stringify(s.engine.runtime);
    const defBefore = JSON.stringify(s.definition);

    // a well-formed file that fails validation at the events stage
    const bad = validFile();
    bad.events[0]!.sequence = 99;
    const r = importRunForgeFile(s, bad, "import-bad");
    expect(r.ok).toBe(false);
    expect(JSON.stringify(s.events)).toBe(eventsBefore);
    expect(JSON.stringify(s.snapshots)).toBe(snapshotsBefore);
    expect(JSON.stringify(s.engine.runtime)).toBe(runtimeBefore);
    expect(JSON.stringify(s.definition)).toBe(defBefore);
    expect(s.engine.runtime.status).toBe("succeeded");
  });

  it("72. a valid import replaces the workflow transactionally", () => {
    const w = wf("w", "W", [task("A", "A", { durationTicks: 1 })], {
      maxConcurrency: 1,
      failurePolicy: "continue-independent",
    });
    const s = runToEnd(freshSession(w));
    const good = validFile();
    const r = importRunForgeFile(s, good, "import-good");
    expect(r.ok).toBe(true);
    expect(s.definition.id).toBe(good.definition.id);
    expect(s.events.length).toBe(good.events.length);
    expect(s.engine.runtime.status).toBe("succeeded");
    expect(taskOf(s, "T5")).toBeDefined();
  });

  it("73. validateRunForgeFile checks settings", () => {
    const file = validFile() as unknown as Record<string, unknown>;
    file.settings = { autoRun: "yes", tickIntervalMs: "fast" };
    const r = validateRunForgeFile(file);
    expect(r.ok).toBe(false);
    expect(r.errors.some((e) => e.includes("autoRun"))).toBe(true);
  });
});
