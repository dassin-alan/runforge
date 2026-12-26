import type { WorkflowEvent, WorkflowDefinition } from "../domain/workflow.js";

interface AttemptInterval {
  start: number;
  end: number;
}

const START_TYPES = new Set(["TASK_STARTED", "COMPENSATION_STARTED"]);
const END_TYPES = new Set([
  "TASK_SUCCEEDED",
  "TASK_ATTEMPT_FAILED",
  "TASK_TIMED_OUT",
  "TASK_FAILED",
  "TASK_CANCELLED",
  "COMPENSATION_SUCCEEDED",
  "COMPENSATION_FAILED",
]);

/**
 * Reconstruct per-attempt running intervals from the immutable event log.
 * An attempt starts at its START event tick and ends at the next terminal
 * event tick (or the current tick if it is still running).
 */
export function buildAttemptIntervals(
  events: WorkflowEvent[],
  currentTick: number,
): AttemptInterval[] {
  const byTask = new Map<string, WorkflowEvent[]>();
  for (const e of events) {
    if (e.taskId === null) continue;
    if (START_TYPES.has(e.type) || END_TYPES.has(e.type)) {
      if (!byTask.has(e.taskId)) byTask.set(e.taskId, []);
      byTask.get(e.taskId)!.push(e);
    }
  }
  const intervals: AttemptInterval[] = [];
  for (const [taskId, taskEvents] of byTask) {
    void taskId;
    for (const e of taskEvents) {
      if (START_TYPES.has(e.type)) {
        let end = currentTick;
        const idx = taskEvents.indexOf(e);
        for (let j = idx + 1; j < taskEvents.length; j++) {
          if (END_TYPES.has(taskEvents[j]!.type)) {
            end = taskEvents[j]!.tick;
            break;
          }
        }
        intervals.push({ start: e.tick, end });
      }
    }
  }
  return intervals;
}

/**
 * Maximum number of tasks observed running (or compensating) simultaneously.
 *
 * Within a single tick the running set shrinks (completions) then grows
 * (scheduling), so the instantaneous maximum for tick T is the maximum of:
 *   - tasks running at the start of T  (started strictly before T, not ended before T)
 *   - tasks running after scheduling   (started by/at T, ends after T)
 */
export function computeMaxConcurrent(
  _definition: WorkflowDefinition,
  events: WorkflowEvent[],
  currentTick: number,
): number {
  const intervals = buildAttemptIntervals(events, currentTick);
  let max = 0;
  for (let t = 1; t <= currentTick; t++) {
    const atStart = intervals.filter((i) => i.start < t && i.end >= t).length;
    const afterSchedule = intervals.filter((i) => i.start <= t && i.end > t).length;
    max = Math.max(max, atStart, afterSchedule);
  }
  return max;
}
