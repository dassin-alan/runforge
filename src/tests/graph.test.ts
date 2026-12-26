import { describe, expect, it } from "vitest";
import {
  computeDependencyDepth,
  naturalCompare,
  topologicalSort,
  validateWorkflowGraph,
  wf,
} from "../index.js";

const simple = (tasks: { id: string; dependsOn?: string[] }[]) =>
  wf(
    "g",
    "G",
    tasks.map((t) => ({
      id: t.id,
      name: t.id,
      dependsOn: t.dependsOn ?? [],
      behavior: "success" as const,
      durationTicks: 1,
      retryPolicy: {
        maxAttempts: 1,
        initialBackoffTicks: 0,
        multiplier: 1,
        maxBackoffTicks: 0,
      },
      timeoutTicks: null,
      resourceLocks: [],
      compensationTaskId: null,
    })),
  );

describe("DAG — validateWorkflowGraph & topologicalSort", () => {
  it("1. empty task list is valid and sorts to empty", () => {
    const w = simple([]);
    expect(validateWorkflowGraph(w).ok).toBe(true);
    expect(topologicalSort(w)).toEqual([]);
  });

  it("2. single task graph is valid", () => {
    const w = simple([{ id: "A" }]);
    expect(validateWorkflowGraph(w).ok).toBe(true);
    expect(topologicalSort(w)).toEqual(["A"]);
  });

  it("3. linear chain topologically sorts correctly", () => {
    const w = simple([{ id: "A" }, { id: "B", dependsOn: ["A"] }, { id: "C", dependsOn: ["B"] }]);
    expect(topologicalSort(w)).toEqual(["A", "B", "C"]);
  });

  it("4. diamond graph produces a valid topological order", () => {
    const w = simple([
      { id: "A" },
      { id: "B", dependsOn: ["A"] },
      { id: "C", dependsOn: ["A"] },
      { id: "D", dependsOn: ["B", "C"] },
    ]);
    const order = topologicalSort(w);
    expect(order).not.toBeNull();
    const idx = new Map((order ?? []).map((id, i) => [id, i]));
    expect(idx.get("A")).toBeLessThan(idx.get("B")!);
    expect(idx.get("A")).toBeLessThan(idx.get("C")!);
    expect(idx.get("B")!).toBeLessThan(idx.get("D")!);
    expect(idx.get("C")!).toBeLessThan(idx.get("D")!);
  });

  it("5. cycle is detected", () => {
    const w = simple([
      { id: "A", dependsOn: ["B"] },
      { id: "B", dependsOn: ["C"] },
      { id: "C", dependsOn: ["A"] },
    ]);
    const res = validateWorkflowGraph(w);
    expect(res.ok).toBe(false);
    expect(topologicalSort(w)).toBeNull();
  });

  it("6. cycle returns the full path A -> B -> C -> A", () => {
    const w = simple([
      { id: "A", dependsOn: ["B"] },
      { id: "B", dependsOn: ["C"] },
      { id: "C", dependsOn: ["A"] },
    ]);
    const res = validateWorkflowGraph(w);
    expect(res.ok).toBe(false);
    expect(res.cyclePath).toEqual(["A", "B", "C", "A"]);
    expect(res.errors.some((e) => e.includes("A → B → C → A"))).toBe(true);
  });

  it("7. missing dependency is reported", () => {
    const w = simple([{ id: "A", dependsOn: ["ghost"] }]);
    const res = validateWorkflowGraph(w);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('depends on missing task "ghost"'))).toBe(true);
  });

  it("8. duplicate id is reported", () => {
    const w = simple([{ id: "A" }, { id: "A" }]);
    const res = validateWorkflowGraph(w);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes('duplicate task id "A"'))).toBe(true);
  });

  it("9. natural order puts task-2 before task-10", () => {
    expect(naturalCompare("task-2", "task-10")).toBeLessThan(0);
    expect(naturalCompare("task-10", "task-2")).toBeGreaterThan(0);
    const w = simple([
      { id: "task-10" },
      { id: "task-2" },
      { id: "task-1" },
      { id: "task-20" },
    ]);
    expect(topologicalSort(w)).toEqual(["task-1", "task-2", "task-10", "task-20"]);
  });

  it("10. depth computation gives longest-path depth", () => {
    const w = simple([
      { id: "A" },
      { id: "B" },
      { id: "C", dependsOn: ["A", "B"] },
      { id: "D", dependsOn: ["C"] },
    ]);
    const depth = computeDependencyDepth(w);
    expect(depth["A"]).toBe(0);
    expect(depth["C"]).toBe(1);
    expect(depth["D"]).toBe(2);
  });

  it("11. self dependency is rejected", () => {
    const w = simple([{ id: "A", dependsOn: ["A"] }]);
    const res = validateWorkflowGraph(w);
    expect(res.ok).toBe(false);
    expect(res.errors.some((e) => e.includes("depends on itself"))).toBe(true);
  });
});
