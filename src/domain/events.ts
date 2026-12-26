import type {
  WorkflowEvent,
  WorkflowEventType,
  WorkflowRuntime,
} from "./workflow.js";

export function createEventId(workflowId: string, sequence: number): string {
  return `${workflowId}:${sequence}`;
}

/**
 * Append an immutable event. The sequence counter strictly increments starting
 * at 1. Events never read the wall clock.
 */
export function appendWorkflowEvent(
  runtime: WorkflowRuntime,
  events: WorkflowEvent[],
  type: WorkflowEventType,
  taskId: string | null,
  payload: unknown,
): WorkflowEvent {
  const sequence = runtime.eventSequence + 1;
  runtime.eventSequence = sequence;
  const event: WorkflowEvent = {
    eventId: createEventId(runtime.workflowId, sequence),
    sequence,
    workflowId: runtime.workflowId,
    tick: runtime.currentTick,
    type,
    taskId,
    payload,
  };
  events.push(event);
  return event;
}
