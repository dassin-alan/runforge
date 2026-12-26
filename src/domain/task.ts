import type {
  TaskDefinition,
  TaskRuntime,
  WorkflowDefinition,
} from "./workflow.js";

export function createTaskRuntime(taskId: string): TaskRuntime {
  return {
    taskId,
    status: "pending",
    attempt: 0,
    startedTick: null,
    finishedTick: null,
    currentAttemptStartedTick: null,
    nextRetryTick: null,
    progressTicks: 0,
    failureReason: null,
  };
}

export function indexTasks(tasks: TaskDefinition[]): Map<string, TaskDefinition> {
  return new Map(tasks.map((t) => [t.id, t]));
}

/**
 * A task is a "compensation task" when some other task references it via
 * compensationTaskId. Compensation tasks do not participate in the normal DAG
 * scheduling; they only run during the compensation phase.
 */
export function isCompensationTask(taskId: string, tasks: TaskDefinition[]): boolean {
  return tasks.some((t) => t.compensationTaskId === taskId);
}

export function isTerminalStatus(status: string): boolean {
  return (
    status === "succeeded" ||
    status === "failed" ||
    status === "blocked" ||
    status === "cancelled" ||
    status === "compensated"
  );
}

export function collectCompensationTaskIds(
  definition: WorkflowDefinition,
): Set<string> {
  const set = new Set<string>();
  for (const t of definition.tasks) {
    if (t.compensationTaskId) set.add(t.compensationTaskId);
  }
  return set;
}
