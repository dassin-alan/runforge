import type { TaskDefinition } from "../domain/workflow.js";
import type { EngineState } from "../domain/workflow.js";

/**
 * Atomically acquire all of a task's resource locks. If ANY lock is held by
 * another task, none are acquired (no partial acquisition).
 */
export function tryAcquireLocks(
  engine: EngineState,
  taskId: string,
  tasks: TaskDefinition[],
): boolean {
  const def = tasks.find((t) => t.id === taskId);
  if (!def || def.resourceLocks.length === 0) return true;
  for (const lock of def.resourceLocks) {
    const holder = engine.runtime.activeLocks[lock];
    if (holder !== undefined && holder !== taskId) return false;
  }
  for (const lock of def.resourceLocks) {
    engine.runtime.activeLocks[lock] = taskId;
  }
  return true;
}

/**
 * Release every resource lock currently held by the task. Returns the list of
 * released locks.
 */
export function releaseTaskLocks(
  engine: EngineState,
  taskId: string,
): string[] {
  const released: string[] = [];
  for (const [lock, holder] of Object.entries(engine.runtime.activeLocks)) {
    if (holder === taskId) {
      delete engine.runtime.activeLocks[lock];
      released.push(lock);
    }
  }
  return released;
}
