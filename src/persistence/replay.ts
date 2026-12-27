import { createEngineState } from "../engine/stateMachine.js";
import { computeMaxConcurrent } from "../engine/concurrency.js";
import type {
  CommandResult,
  EngineState,
  WorkflowDefinition,
  WorkflowEvent,
} from "../domain/workflow.js";

const COMMAND_EVENT_TYPES = new Set([
  "WORKFLOW_STARTED",
  "WORKFLOW_PAUSED",
  "WORKFLOW_RESUMED",
  "WORKFLOW_CANCELLED",
  "TICK_ADVANCED",
  "RECOVERY_COMPLETED",
]);

export function collectCommandIds(events: WorkflowEvent[]): string[] {
  const ids: string[] = [];
  for (const e of events) {
    if (COMMAND_EVENT_TYPES.has(e.type)) {
      const payload = e.payload as { commandId?: string };
      if (payload && typeof payload.commandId === "string") {
        ids.push(payload.commandId);
      }
    }
  }
  return ids;
}

export function rebuildCommandResults(
  events: WorkflowEvent[],
): Record<string, CommandResult> {
  const results: Record<string, CommandResult> = {};
  for (const e of events) {
    if (!COMMAND_EVENT_TYPES.has(e.type)) continue;
    const payload = e.payload as { commandId?: string };
    if (!payload || typeof payload.commandId !== "string") continue;
    if (results[payload.commandId]) continue;
    if (e.type === "TICK_ADVANCED") {
      results[payload.commandId] = { ok: true, applied: true, payload: { tick: e.tick } };
    } else if (e.type === "RECOVERY_COMPLETED") {
      const p = payloadAsObject(e);
      results[payload.commandId] = {
        ok: true,
        applied: true,
        payload: {
          ok: true,
          applied: true,
          source: p.source,
          snapshotEventSequence: p.snapshotEventSequence,
          crashPointEvents: p.crashPointEvents,
        },
      };
    } else if (e.type === "WORKFLOW_STARTED") {
      results[payload.commandId] = {
        ok: true,
        applied: true,
        payload: { workflowId: e.workflowId },
      };
    } else {
      results[payload.commandId] = { ok: true, applied: true, payload: {} };
    }
  }
  return results;
}

function payloadAsObject(e: WorkflowEvent): Record<string, unknown> {
  if (e.payload === null || typeof e.payload !== "object") return {};
  return e.payload as Record<string, unknown>;
}

function applyEvent(
  engine: EngineState,
  definition: WorkflowDefinition,
  e: WorkflowEvent,
): void {
  const rt = engine.runtime;
  const byId = new Map(definition.tasks.map((t) => [t.id, t]));
  rt.eventSequence = e.sequence;
  rt.currentTick = e.tick;
  const p = payloadAsObject(e);

  switch (e.type) {
    case "WORKFLOW_STARTED":
      rt.status = "running";
      break;
    case "WORKFLOW_PAUSED":
      rt.status = "paused";
      break;
    case "WORKFLOW_RESUMED":
      rt.status = "running";
      break;
    case "WORKFLOW_CANCELLED":
      rt.status = "cancelled";
      break;
    case "WORKFLOW_SUCCEEDED":
      rt.status = "succeeded";
      break;
    case "WORKFLOW_FAILED":
      rt.status = "failed";
      break;
    case "WORKFLOW_COMPENSATING":
      rt.status = "compensating";
      break;
    case "WORKFLOW_COMPENSATED":
      rt.status = "compensated";
      break;
    case "TICK_ADVANCED":
      break;
    case "SNAPSHOT_CREATED":
      rt.snapshotCount += 1;
      break;
    case "TASK_READY": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "ready";
      break;
    }
    case "TASK_STARTED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "running";
      tr.attempt = typeof p.attempt === "number" ? p.attempt : tr.attempt;
      const startedTick = typeof p.startedTick === "number" ? p.startedTick : e.tick;
      tr.startedTick = tr.startedTick ?? startedTick;
      tr.currentAttemptStartedTick = startedTick;
      tr.progressTicks = 0;
      tr.nextRetryTick = null;
      tr.failureReason = null;
      break;
    }
    case "TASK_PROGRESS": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.progressTicks = typeof p.progressTicks === "number" ? p.progressTicks : tr.progressTicks;
      break;
    }
    case "TASK_SUCCEEDED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "succeeded";
      tr.finishedTick = e.tick;
      const def = byId.get(e.taskId);
      tr.progressTicks = def ? def.durationTicks : tr.progressTicks;
      tr.failureReason = null;
      break;
    }
    case "TASK_ATTEMPT_FAILED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "failed";
      tr.failureReason =
        typeof p.failureReason === "string" ? p.failureReason : "attempt-failed";
      break;
    }
    case "TASK_RETRY_SCHEDULED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "waiting-retry";
      tr.nextRetryTick =
        typeof p.nextRetryTick === "number" ? p.nextRetryTick : e.tick;
      tr.failureReason =
        typeof p.failureReason === "string" ? p.failureReason : "retry";
      break;
    }
    case "TASK_TIMED_OUT": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.failureReason = "timeout";
      break;
    }
    case "TASK_FAILED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "failed";
      tr.finishedTick = e.tick;
      tr.failureReason =
        typeof p.failureReason === "string" ? p.failureReason : "failed";
      break;
    }
    case "TASK_BLOCKED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "blocked";
      break;
    }
    case "TASK_CANCELLED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "cancelled";
      tr.finishedTick = e.tick;
      break;
    }
    case "LOCK_ACQUIRED": {
      if (e.taskId === null) break;
      const locks = p.locks;
      if (Array.isArray(locks)) {
        for (const lock of locks) {
          if (typeof lock === "string") rt.activeLocks[lock] = e.taskId;
        }
      }
      break;
    }
    case "LOCK_RELEASED": {
      if (e.taskId === null) break;
      const locks = p.locks;
      if (Array.isArray(locks)) {
        for (const lock of locks) {
          if (typeof lock === "string" && rt.activeLocks[lock] === e.taskId) {
            delete rt.activeLocks[lock];
          }
        }
      }
      break;
    }
    case "COMPENSATION_STARTED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "compensating";
      tr.attempt = typeof p.attempt === "number" ? p.attempt : tr.attempt;
      tr.currentAttemptStartedTick =
        typeof p.startedTick === "number" ? p.startedTick : e.tick;
      tr.progressTicks = 0;
      tr.nextRetryTick = null;
      break;
    }
    case "COMPENSATION_SUCCEEDED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "compensated";
      tr.finishedTick = e.tick;
      const def = byId.get(e.taskId);
      tr.progressTicks = def ? def.durationTicks : tr.progressTicks;
      tr.failureReason = null;
      break;
    }
    case "COMPENSATION_FAILED": {
      if (e.taskId === null) break;
      const tr = rt.tasks[e.taskId];
      if (!tr) break;
      tr.status = "failed";
      tr.finishedTick = e.tick;
      tr.failureReason =
        typeof p.failureReason === "string" ? p.failureReason : "compensation-failed";
      break;
    }
    case "RECOVERY_COMPLETED":
      break;
  }
}

function derive(engine: EngineState, definition: WorkflowDefinition, events: WorkflowEvent[]): void {
  const rt = engine.runtime;

  // taskWaitingTicks from the last TASK_READY tick per ready task.
  const lastReady = new Map<string, number>();
  for (const e of events) {
    if (e.type === "TASK_READY" && e.taskId !== null) {
      lastReady.set(e.taskId, e.tick);
    }
  }
  for (const [id, tr] of Object.entries(rt.tasks)) {
    if (tr.status === "ready") {
      const t = lastReady.get(id) ?? rt.currentTick;
      engine.taskWaitingTicks[id] = Math.max(0, rt.currentTick - t);
    } else {
      engine.taskWaitingTicks[id] = 0;
    }
  }

  // completionOrder: order of successful completions.
  engine.completionOrder = events
    .filter((e) => e.type === "TASK_SUCCEEDED" && e.taskId !== null)
    .map((e) => e.taskId as string);

  // compensationQueue: reverse completion order, minus terminal/in-flight tasks.
  if (rt.status === "compensating") {
    const queue: string[] = [];
    for (let i = engine.completionOrder.length - 1; i >= 0; i--) {
      const id = engine.completionOrder[i]!;
      const def = definition.tasks.find((t) => t.id === id);
      if (!def || !def.compensationTaskId) continue;
      const compId = def.compensationTaskId;
      const compTr = rt.tasks[compId];
      const state = compTr ? compTr.status : "pending";
      if (
        state === "compensated" ||
        state === "failed" ||
        state === "compensating" ||
        state === "running"
      ) {
        continue;
      }
      if (!queue.includes(compId)) queue.push(compId);
    }
    engine.compensationQueue = queue;
  } else {
    engine.compensationQueue = [];
  }

  // metrics derived from the event log.
  engine.metrics.retryCount = events.filter(
    (e) => e.type === "TASK_RETRY_SCHEDULED",
  ).length;
  engine.metrics.timeoutCount = events.filter(
    (e) => e.type === "TASK_TIMED_OUT",
  ).length;
  engine.metrics.totalExecutionTicks = events.filter(
    (e) => e.type === "TICK_ADVANCED",
  ).length;
  engine.metrics.restoreCount = events.filter(
    (e) => e.type === "RECOVERY_COMPLETED",
  ).length;
  engine.metrics.maxConcurrentObserved = computeMaxConcurrent(
    definition,
    events,
    rt.currentTick,
  );

  engine.processedCommandIds = collectCommandIds(events);
  engine.commandResults = rebuildCommandResults(events);
}

/**
 * Deterministically reconstruct the full engine state from the immutable
 * event log. Calling this any number of times with the same events yields the
 * same state and produces no new events.
 */
export function replayWorkflowEvents(
  definition: WorkflowDefinition,
  events: WorkflowEvent[],
): EngineState {
  const engine = createEngineState(definition);
  const sorted = [...events].sort((a, b) => a.sequence - b.sequence);
  for (const e of sorted) {
    applyEvent(engine, definition, e);
  }
  engine.runtime.snapshotCount = sorted.filter(
    (e) => e.type === "SNAPSHOT_CREATED",
  ).length;
  derive(engine, definition, sorted);
  return engine;
}
