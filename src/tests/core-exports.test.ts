import { describe, expect, it } from "vitest";
import * as engine from "../index.js";

const REQUIRED_EXPORTS = [
  "validateWorkflowGraph",
  "topologicalSort",
  "createWorkflowRuntime",
  "startWorkflow",
  "pauseWorkflow",
  "resumeWorkflow",
  "cancelWorkflow",
  "advanceWorkflowTick",
  "calculateBackoff",
  "tryAcquireLocks",
  "releaseTaskLocks",
  "startCompensation",
  "appendWorkflowEvent",
  "replayWorkflowEvents",
  "createWorkflowSnapshot",
  "restoreWorkflow",
  "validateRunForgeFile",
  "selectWorkflowMetrics",
];

describe("Core exports", () => {
  it("every required core export exists and is a function", () => {
    for (const name of REQUIRED_EXPORTS) {
      expect(typeof (engine as Record<string, unknown>)[name], name).toBe("function");
    }
  });

  it("no forbidden state management libraries are imported", () => {
    const src = `
      ${Object.keys(engine).join(" ")}
    `;
    const forbidden = [
      "redux",
      "zustand",
      "mobx",
      "xstate",
      "tailwind",
      "@reduxjs",
    ];
    for (const f of forbidden) {
      expect(src.toLowerCase()).not.toContain(f);
    }
  });
});
