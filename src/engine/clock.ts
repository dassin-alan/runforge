import type { WorkflowRuntime } from "../domain/workflow.js";

/**
 * Deterministic virtual clock. `tick` only ever increments by 1 via
 * advanceTick(). No wall clock is ever consulted.
 */
export interface VirtualClock {
  tick: number;
}

export function advanceTick(clock: { tick: number }): number {
  clock.tick += 1;
  return clock.tick;
}

export function currentTick(runtime: WorkflowRuntime): number {
  return runtime.currentTick;
}
