import {
  advanceWorkflowTick,
  createWorkflowSession,
  startWorkflow,
} from "../index.js";
import type {
  TaskRuntime,
  WorkflowDefinition,
  WorkflowEvent,
  WorkflowSession,
} from "../index.js";

export function freshSession(definition: WorkflowDefinition): WorkflowSession {
  return createWorkflowSession(definition);
}

/**
 * Start the workflow and advance ticks until it reaches a terminal state.
 * Throws if the workflow does not terminate within maxTicks.
 */
export function runToEnd(
  session: WorkflowSession,
  maxTicks = 1000,
): WorkflowSession {
  if (session.engine.runtime.status === "idle") {
    const r = startWorkflow(session, "start-test");
    if (!r.ok) throw new Error(`start failed: ${r.error}`);
  }
  let guard = 0;
  while (
    session.engine.runtime.status === "running" ||
    session.engine.runtime.status === "compensating"
  ) {
    const r = advanceWorkflowTick(session, `tick-${guard}`);
    if (!r.ok) {
      throw new Error(`tick failed at ${guard}: ${r.error}`);
    }
    guard++;
    if (guard > maxTicks) {
      throw new Error("workflow did not terminate within maxTicks");
    }
  }
  return session;
}

export function statusOf(session: WorkflowSession, taskId: string): string {
  return session.engine.runtime.tasks[taskId]!.status;
}

export function taskOf(session: WorkflowSession, taskId: string): TaskRuntime {
  return session.engine.runtime.tasks[taskId]!;
}

export function eventsOfType(
  session: WorkflowSession,
  type: string,
): WorkflowEvent[] {
  return session.events.filter((e) => e.type === type);
}

export function eventForTask(
  session: WorkflowSession,
  type: string,
  taskId: string,
): WorkflowEvent | undefined {
  return session.events.find((e) => e.type === type && e.taskId === taskId);
}

export function lastEventForTask(
  session: WorkflowSession,
  type: string,
  taskId: string,
): WorkflowEvent | undefined {
  const matches = session.events.filter(
    (e) => e.type === type && e.taskId === taskId,
  );
  return matches[matches.length - 1];
}

export function eventsForTask(
  session: WorkflowSession,
  type: string,
  taskId: string,
): WorkflowEvent[] {
  return session.events.filter(
    (e) => e.type === type && e.taskId === taskId,
  );
}

export function payloadOf(e: WorkflowEvent | undefined): Record<string, unknown> {
  if (!e || e.payload === null || typeof e.payload !== "object") return {};
  return e.payload as Record<string, unknown>;
}

export function sequenceOfType(
  session: WorkflowSession,
  type: string,
  taskId?: string,
): number[] {
  return session.events
    .filter((e) => e.type === type && (taskId === undefined || e.taskId === taskId))
    .map((e) => e.sequence);
}

export function tickOfType(
  session: WorkflowSession,
  type: string,
  taskId?: string,
): number[] {
  return session.events
    .filter((e) => e.type === type && (taskId === undefined || e.taskId === taskId))
    .map((e) => e.tick);
}

/**
 * Compare two runtimes ignoring the event sequence counter, which naturally
 * grows by one every time restoreWorkflow appends a RECOVERY_COMPLETED event.
 */
export function runtimeStateEquals(
  actual: import("../index.js").WorkflowRuntime,
  expected: import("../index.js").WorkflowRuntime,
): boolean {
  const { eventSequence: _a, ...aRest } = actual;
  const { eventSequence: _b, ...bRest } = expected;
  void _a;
  void _b;
  return JSON.stringify(aRest) === JSON.stringify(bRest);
}
