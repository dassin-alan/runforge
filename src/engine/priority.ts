import { naturalCompare } from "./graph.js";

/**
 * Deterministic ready-task priority:
 * 1. longer waiting (more ticks since becoming ready) wins,
 * 2. deeper dependency depth wins,
 * 3. natural task id order breaks ties.
 */
export function compareTaskPriority(
  a: string,
  b: string,
  waiting: Record<string, number>,
  depth: Record<string, number>,
): number {
  const waitDiff = (waiting[b] ?? 0) - (waiting[a] ?? 0);
  if (waitDiff !== 0) return waitDiff;
  const depthDiff = (depth[b] ?? 0) - (depth[a] ?? 0);
  if (depthDiff !== 0) return depthDiff;
  return naturalCompare(a, b);
}
