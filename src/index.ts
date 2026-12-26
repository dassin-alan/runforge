// Public API surface of RunForge.

// ---- domain ----
export * from "./domain/workflow.js";
export * from "./domain/task.js";
export * from "./domain/events.js";

// ---- engine ----
export { naturalCompare, topologicalSort, validateWorkflowGraph, computeDependencyDepth, computeDescendants } from "./engine/graph.js";
export { compareTaskPriority } from "./engine/priority.js";
export { advanceTick, currentTick } from "./engine/clock.js";
export { calculateBackoff } from "./engine/retry.js";
export { tryAcquireLocks, releaseTaskLocks } from "./engine/locks.js";
export { buildCompensationQueue, startCompensation } from "./engine/compensation.js";
export { createWorkflowRuntime, createEngineState, createWorkflowSession, cloneSession } from "./engine/stateMachine.js";
export { advanceWorkflowTick } from "./engine/tick.js";
export { startWorkflow, pauseWorkflow, resumeWorkflow, cancelWorkflow, resetWorkflow, loadScenarioIntoSession } from "./engine/control.js";
export { generateCommandId } from "./engine/commands.js";
export { scheduleTick } from "./engine/scheduler.js";
export { computeMaxConcurrent, buildAttemptIntervals } from "./engine/concurrency.js";

// ---- persistence ----
export { stableStringify, checksumOf, createWorkflowSnapshot, isValidSnapshot, sortSnapshots } from "./persistence/snapshot.js";
export { replayWorkflowEvents, collectCommandIds, rebuildCommandResults } from "./persistence/replay.js";
export { simulateCrash, restoreWorkflow } from "./persistence/recovery.js";
export { exportRunForgeFile, importRunForgeFile } from "./persistence/transfer.js";

// ---- validation ----
export { validateRunForgeFile, buildRunForgeFile } from "./validation/validator.js";

// ---- metrics ----
export { selectWorkflowMetrics } from "./metrics/selectors.js";

// ---- scenarios ----
export { SCENARIOS, getScenario, task, wf } from "./scenarios/index.js";
export type { ScenarioDefinition } from "./scenarios/index.js";
