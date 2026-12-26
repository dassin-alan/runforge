import type {
  EngineState,
  WorkflowDefinition,
} from "../domain/workflow.js";
import { collectCompensationTaskIds } from "../domain/task.js";

/**
 * Build the compensation queue in reverse completion order: the most recently
 * succeeded task is compensated first.
 */
export function buildCompensationQueue(
  engine: EngineState,
  definition: WorkflowDefinition,
): string[] {
  const byId = new Map(definition.tasks.map((t) => [t.id, t]));
  const queue: string[] = [];
  for (let i = engine.completionOrder.length - 1; i >= 0; i--) {
    const taskId = engine.completionOrder[i]!;
    const def = byId.get(taskId);
    if (def && def.compensationTaskId) {
      queue.push(def.compensationTaskId);
    }
  }
  return queue;
}

/**
 * Start compensation: switch the workflow to the compensating state and build
 * the compensation queue. Returns the queue.
 */
export function startCompensation(
  engine: EngineState,
  definition: WorkflowDefinition,
): string[] {
  engine.runtime.status = "compensating";
  engine.compensationQueue = buildCompensationQueue(engine, definition);
  return engine.compensationQueue;
}

export function compensationTaskIds(
  definition: WorkflowDefinition,
): Set<string> {
  return collectCompensationTaskIds(definition);
}
