import {
  createTaskRuntime,
  indexTasks,
} from "../domain/task.js";
import type {
  EngineState,
  WorkflowDefinition,
  WorkflowRuntime,
  WorkflowSession,
} from "../domain/workflow.js";
import { computeDependencyDepth } from "./graph.js";

export function createWorkflowRuntime(
  definition: WorkflowDefinition,
): WorkflowRuntime {
  const tasks: Record<string, WorkflowRuntime["tasks"][string]> = {};
  for (const t of definition.tasks) {
    tasks[t.id] = createTaskRuntime(t.id);
  }
  return {
    workflowId: definition.id,
    status: "idle",
    currentTick: 0,
    tasks,
    activeLocks: {},
    eventSequence: 0,
    snapshotCount: 0,
  };
}

export function createEngineState(definition: WorkflowDefinition): EngineState {
  return {
    runtime: createWorkflowRuntime(definition),
    processedCommandIds: [],
    taskWaitingTicks: {},
    dependencyDepth: computeDependencyDepth(definition),
    completionOrder: [],
    compensationQueue: [],
    metrics: {
      retryCount: 0,
      timeoutCount: 0,
      restoreCount: 0,
      maxConcurrentObserved: 0,
      totalExecutionTicks: 0,
    },
    commandResults: {},
  };
}

export function createWorkflowSession(
  definition: WorkflowDefinition,
): WorkflowSession {
  return {
    definition,
    engine: createEngineState(definition),
    events: [],
    snapshots: [],
    settings: { autoRun: false, tickIntervalMs: 250 },
    crashed: false,
  };
}

export function cloneEngineState(engine: EngineState): EngineState {
  return structuredClone(engine);
}

export function cloneSession(session: WorkflowSession): WorkflowSession {
  return structuredClone(session);
}

export function indexDefinition(
  definition: WorkflowDefinition,
): Map<string, WorkflowDefinition["tasks"][number]> {
  return indexTasks(definition.tasks);
}
