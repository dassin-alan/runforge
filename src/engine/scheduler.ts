import { appendWorkflowEvent } from "../domain/events.js";
import { isCompensationTask } from "../domain/task.js";
import type {
  EngineState,
  TaskDefinition,
  TaskRuntime,
  WorkflowEventType,
  WorkflowSession,
} from "../domain/workflow.js";
import { computeDescendants } from "./graph.js";
import { compareTaskPriority } from "./priority.js";
import { releaseTaskLocks, tryAcquireLocks } from "./locks.js";
import { calculateBackoff } from "./retry.js";
import { startCompensation } from "./compensation.js";
import { computeMaxConcurrent } from "./concurrency.js";
import { createWorkflowSnapshot } from "../persistence/snapshot.js";

export type EventRecorder = (
  type: WorkflowEventType,
  taskId: string | null,
  payload: unknown,
) => void;

/**
 * Recorder that appends an immutable event and auto-creates a snapshot every
 * 25 events.
 */
export function makeRecorder(session: WorkflowSession): EventRecorder {
  return (type, taskId, payload) => {
    appendWorkflowEvent(
      session.engine.runtime,
      session.events,
      type,
      taskId,
      payload,
    );
    if (session.events.length > 0 && session.events.length % 25 === 0) {
      createWorkflowSnapshot(session);
    }
  };
}

function runningCount(engine: EngineState): number {
  let count = 0;
  for (const tr of Object.values(engine.runtime.tasks)) {
    if (tr.status === "running" || tr.status === "compensating") count++;
  }
  return count;
}

function releaseAndRecord(
  session: WorkflowSession,
  taskId: string,
  record: EventRecorder,
): void {
  const released = releaseTaskLocks(session.engine, taskId);
  if (released.length > 0) {
    record("LOCK_RELEASED", taskId, { locks: released });
  }
}

function normalAttemptFailed(
  behavior: TaskDefinition["behavior"],
  attempt: number,
): boolean {
  return behavior === "always-fail" || (behavior === "fail-once" && attempt === 1);
}

function attemptFailureReason(
  def: TaskDefinition,
  attempt: number,
): string {
  if (def.behavior === "always-fail") return "always-fail";
  if (def.behavior === "fail-once" && attempt === 1) return "fail-once";
  return "unknown-failure";
}

function handleAttemptFailure(
  session: WorkflowSession,
  tr: TaskRuntime,
  reason: string,
  record: EventRecorder,
  isCompensation: boolean,
): void {
  const engine = session.engine;
  const def = indexFor(session, tr.taskId);
  const attempt = tr.attempt;
  record("TASK_ATTEMPT_FAILED", tr.taskId, {
    attempt,
    failureReason: reason,
  });
  releaseAndRecord(session, tr.taskId, record);

  if (attempt < def.retryPolicy.maxAttempts) {
    const backoff = calculateBackoff(attempt, def.retryPolicy);
    tr.status = "waiting-retry";
    tr.nextRetryTick = engine.runtime.currentTick + backoff;
    tr.failureReason = reason;
    record("TASK_RETRY_SCHEDULED", tr.taskId, {
      attempt,
      nextRetryTick: tr.nextRetryTick,
      backoffTicks: backoff,
      failureReason: reason,
    });
    engine.metrics.retryCount += 1;
    if (isCompensation) {
      // compensation tasks re-enter the pool at the front
      if (!engine.compensationQueue.includes(tr.taskId)) {
        engine.compensationQueue.unshift(tr.taskId);
      }
    }
  } else if (isCompensation) {
    tr.status = "failed";
    tr.finishedTick = engine.runtime.currentTick;
    tr.failureReason = reason;
    record("COMPENSATION_FAILED", tr.taskId, {
      forTask: tr.taskId,
      failureReason: reason,
    });
    record("WORKFLOW_FAILED", null, { failureReason: reason });
    engine.runtime.status = "failed";
  } else {
    tr.status = "failed";
    tr.finishedTick = engine.runtime.currentTick;
    tr.failureReason = reason;
    record("TASK_FAILED", tr.taskId, {
      attempt,
      failureReason: reason,
    });
    applyFailurePolicy(session, tr.taskId, record);
  }
}

function completeNormalAttempt(
  session: WorkflowSession,
  tr: TaskRuntime,
  record: EventRecorder,
): void {
  const engine = session.engine;
  const def = indexFor(session, tr.taskId);
  const attempt = tr.attempt;
  if (!normalAttemptFailed(def.behavior, attempt)) {
    tr.status = "succeeded";
    tr.finishedTick = engine.runtime.currentTick;
    tr.progressTicks = def.durationTicks;
    tr.failureReason = null;
    record("TASK_SUCCEEDED", tr.taskId, { attempt });
    releaseAndRecord(session, tr.taskId, record);
    engine.completionOrder.push(tr.taskId);
    if (
      engine.runtime.status === "compensating" &&
      def.compensationTaskId &&
      !engine.compensationQueue.includes(def.compensationTaskId)
    ) {
      engine.compensationQueue.unshift(def.compensationTaskId);
    }
  } else {
    handleAttemptFailure(
      session,
      tr,
      attemptFailureReason(def, attempt),
      record,
      false,
    );
  }
}

function completeCompensationAttempt(
  session: WorkflowSession,
  tr: TaskRuntime,
  record: EventRecorder,
): void {
  const engine = session.engine;
  const def = indexFor(session, tr.taskId);
  const attempt = tr.attempt;
  if (!normalAttemptFailed(def.behavior, attempt)) {
    tr.status = "compensated";
    tr.finishedTick = engine.runtime.currentTick;
    tr.progressTicks = def.durationTicks;
    tr.failureReason = null;
    record("COMPENSATION_SUCCEEDED", tr.taskId, {
      forTask: tr.taskId,
      attempt,
    });
    releaseAndRecord(session, tr.taskId, record);
  } else {
    handleAttemptFailure(
      session,
      tr,
      attemptFailureReason(def, attempt),
      record,
      true,
    );
  }
}

function timeoutAttempt(
  session: WorkflowSession,
  tr: TaskRuntime,
  record: EventRecorder,
): void {
  const engine = session.engine;
  const def = indexFor(session, tr.taskId);
  const isComp = isCompensationTask(tr.taskId, session.definition.tasks);
  tr.failureReason = "timeout";
  record("TASK_TIMED_OUT", tr.taskId, {
    attempt: tr.attempt,
    timeoutTicks: def.timeoutTicks,
  });
  engine.metrics.timeoutCount += 1;
  releaseAndRecord(session, tr.taskId, record);

  if (tr.attempt < def.retryPolicy.maxAttempts) {
    const backoff = calculateBackoff(tr.attempt, def.retryPolicy);
    tr.status = "waiting-retry";
    tr.nextRetryTick = engine.runtime.currentTick + backoff;
    record("TASK_RETRY_SCHEDULED", tr.taskId, {
      attempt: tr.attempt,
      nextRetryTick: tr.nextRetryTick,
      backoffTicks: backoff,
      failureReason: "timeout",
    });
    engine.metrics.retryCount += 1;
    if (isComp) {
      if (!engine.compensationQueue.includes(tr.taskId)) {
        engine.compensationQueue.unshift(tr.taskId);
      }
    }
  } else if (isComp) {
    tr.status = "failed";
    tr.finishedTick = engine.runtime.currentTick;
    record("COMPENSATION_FAILED", tr.taskId, {
      forTask: tr.taskId,
      failureReason: "timeout",
    });
    record("WORKFLOW_FAILED", null, { failureReason: "timeout" });
    engine.runtime.status = "failed";
  } else {
    tr.status = "failed";
    tr.finishedTick = engine.runtime.currentTick;
    record("TASK_FAILED", tr.taskId, {
      attempt: tr.attempt,
      failureReason: "timeout",
    });
    applyFailurePolicy(session, tr.taskId, record);
  }
}

function indexFor(session: WorkflowSession, taskId: string): TaskDefinition {
  const found = session.definition.tasks.find((t) => t.id === taskId);
  if (!found) throw new Error(`unknown task "${taskId}"`);
  return found;
}

function applyFailurePolicy(
  session: WorkflowSession,
  failedTaskId: string,
  record: EventRecorder,
): void {
  const engine = session.engine;
  const def = session.definition;
  const failedReason =
    engine.runtime.tasks[failedTaskId]?.failureReason ?? "task-failed";

  if (def.failurePolicy === "stop") {
    engine.runtime.status = "failed";
    for (const tr of Object.values(engine.runtime.tasks)) {
      if (tr.status === "pending" || tr.status === "ready" || tr.status === "waiting-retry") {
        tr.status = "blocked";
        record("TASK_BLOCKED", tr.taskId, { reason: "workflow-stopped" });
      } else if (tr.status === "running" || tr.status === "compensating") {
        tr.status = "cancelled";
        tr.finishedTick = engine.runtime.currentTick;
        record("TASK_CANCELLED", tr.taskId, {});
        releaseAndRecord(session, tr.taskId, record);
      }
    }
    record("WORKFLOW_FAILED", null, { failureReason: failedReason });
  } else if (def.failurePolicy === "continue-independent") {
    const descendants = computeDescendants(def, failedTaskId);
    for (const id of descendants) {
      const tr = engine.runtime.tasks[id];
      if (!tr) continue;
      if (
        tr.status === "pending" ||
        tr.status === "ready" ||
        tr.status === "waiting-retry"
      ) {
        tr.status = "blocked";
        record("TASK_BLOCKED", id, {
          reason: `dependency-${failedTaskId}-failed`,
        });
      }
    }
  } else {
    // compensate
    startCompensation(engine, def);
    record("WORKFLOW_COMPENSATING", null, { failureReason: failedReason });
  }
}

function activateRetries(
  session: WorkflowSession,
  record: EventRecorder,
): void {
  const engine = session.engine;
  const compIds = new Set(
    session.definition.tasks
      .filter((t) => t.compensationTaskId)
      .map((t) => t.compensationTaskId),
  );
  for (const tr of Object.values(engine.runtime.tasks)) {
    if (
      tr.status === "waiting-retry" &&
      tr.nextRetryTick !== null &&
      tr.nextRetryTick <= engine.runtime.currentTick
    ) {
      if (compIds.has(tr.taskId)) {
        tr.status = "pending";
        if (!engine.compensationQueue.includes(tr.taskId)) {
          engine.compensationQueue.unshift(tr.taskId);
        }
      } else {
        tr.status = "ready";
        engine.taskWaitingTicks[tr.taskId] = 0;
      }
      record("TASK_READY", tr.taskId, { reason: "retry-ready" });
    }
  }
}

function updatePendingTasks(
  session: WorkflowSession,
  record: EventRecorder,
): void {
  const engine = session.engine;
  const byId = new Map(session.definition.tasks.map((t) => [t.id, t]));
  for (const tr of Object.values(engine.runtime.tasks)) {
    if (tr.status !== "pending") continue;
    const def = byId.get(tr.taskId);
    if (!def) continue;
    // Compensation tasks are driven by the compensation queue, never by the
    // normal DAG ready logic.
    if (isCompensationTask(tr.taskId, session.definition.tasks)) continue;
    let allDepSucceeded = true;
    let blockedBy: string | null = null;
    for (const dep of def.dependsOn) {
      const depTr = engine.runtime.tasks[dep];
      if (!depTr || depTr.status !== "succeeded") {
        allDepSucceeded = false;
      }
      if (depTr && (depTr.status === "failed" || depTr.status === "cancelled" || depTr.status === "blocked")) {
        blockedBy = dep;
      }
    }
    if (blockedBy !== null && !allDepSucceeded) {
      tr.status = "blocked";
      record("TASK_BLOCKED", tr.taskId, {
        reason: `dependency-${blockedBy}-unrecoverable`,
      });
    } else if (allDepSucceeded) {
      tr.status = "ready";
      engine.taskWaitingTicks[tr.taskId] = 0;
      record("TASK_READY", tr.taskId, { reason: "dependencies-satisfied" });
    }
  }
}

function scheduleCompensationTasks(
  session: WorkflowSession,
  record: EventRecorder,
): void {
  const engine = session.engine;
  const def = session.definition;
  let used = runningCount(engine);
  const queue = engine.compensationQueue;
  for (let i = 0; i < queue.length && used < def.maxConcurrency; ) {
    const compId = queue[i]!;
    const tr = engine.runtime.tasks[compId];
    if (!tr) {
      i++;
      continue;
    }
    const eligible =
      tr.status === "pending" ||
      (tr.status === "waiting-retry" &&
        tr.nextRetryTick !== null &&
        tr.nextRetryTick <= engine.runtime.currentTick);
    if (!eligible) {
      i++;
      continue;
    }
    if (tryAcquireLocks(engine, compId, def.tasks)) {
      tr.status = "compensating";
      tr.attempt += 1;
      tr.currentAttemptStartedTick = engine.runtime.currentTick;
      tr.progressTicks = 0;
      tr.nextRetryTick = null;
      tr.failureReason = null;
      const defOfComp = indexFor(session, compId);
      record("COMPENSATION_STARTED", compId, {
        forTask: defOfComp.id,
        attempt: tr.attempt,
        startedTick: engine.runtime.currentTick,
      });
      if (defOfComp.resourceLocks.length > 0) {
        record("LOCK_ACQUIRED", compId, { locks: defOfComp.resourceLocks });
      }
      used += 1;
      queue.splice(i, 1);
    } else {
      i++;
    }
  }
}

function scheduleNormalTasks(
  session: WorkflowSession,
  record: EventRecorder,
): void {
  const engine = session.engine;
  const def = session.definition;
  let used = runningCount(engine);

  for (const tr of Object.values(engine.runtime.tasks)) {
    if (tr.status === "ready") {
      engine.taskWaitingTicks[tr.taskId] =
        (engine.taskWaitingTicks[tr.taskId] ?? 0) + 1;
    }
  }

  const readyTasks = Object.values(engine.runtime.tasks)
    .filter((tr) => tr.status === "ready")
    .map((tr) => tr.taskId)
    .sort((a, b) =>
      compareTaskPriority(a, b, engine.taskWaitingTicks, engine.dependencyDepth),
    );

  for (const id of readyTasks) {
    if (used >= def.maxConcurrency) break;
    const tr = engine.runtime.tasks[id]!;
    const defOfTask = indexFor(session, id);
    if (tryAcquireLocks(engine, id, def.tasks)) {
      tr.status = "running";
      tr.attempt += 1;
      tr.startedTick = tr.startedTick ?? engine.runtime.currentTick;
      tr.currentAttemptStartedTick = engine.runtime.currentTick;
      tr.progressTicks = 0;
      tr.nextRetryTick = null;
      tr.failureReason = null;
      engine.taskWaitingTicks[id] = 0;
      record("TASK_STARTED", id, {
        attempt: tr.attempt,
        startedTick: engine.runtime.currentTick,
      });
      if (defOfTask.resourceLocks.length > 0) {
        record("LOCK_ACQUIRED", id, { locks: defOfTask.resourceLocks });
      }
      used += 1;
    }
  }
}

function checkTerminal(session: WorkflowSession, record: EventRecorder): void {
  const engine = session.engine;
  const status = engine.runtime.status;
  const statuses = Object.values(engine.runtime.tasks).map((tr) => tr.status);

  if (status === "running") {
    const hasActive = statuses.some((s) =>
      ["pending", "ready", "running", "waiting-retry"].includes(s),
    );
    if (!hasActive) {
      const hasFailure = statuses.some((s) =>
        ["failed", "blocked"].includes(s),
      );
      if (hasFailure) {
        engine.runtime.status = "failed";
        const failedTask = Object.values(engine.runtime.tasks).find((tr) =>
          ["failed", "blocked"].includes(tr.status),
        );
        record("WORKFLOW_FAILED", null, {
          failureReason: failedTask?.failureReason ?? "task-failed",
        });
      } else {
        engine.runtime.status = "succeeded";
        record("WORKFLOW_SUCCEEDED", null, {});
      }
    }
  } else if (status === "compensating") {
    const compIds = new Set(
      session.definition.tasks
        .filter((t) => t.compensationTaskId)
        .map((t) => t.compensationTaskId),
    );
    let compActive = engine.compensationQueue.length > 0;
    if (!compActive) {
      for (const tr of Object.values(engine.runtime.tasks)) {
        if (tr.status === "compensating") {
          compActive = true;
          break;
        }
        if (tr.status === "waiting-retry" && compIds.has(tr.taskId)) {
          compActive = true;
          break;
        }
      }
    }
    if (!compActive) {
      const anyCompFailed = Object.values(engine.runtime.tasks).some(
        (tr) => tr.status === "failed" && compIds.has(tr.taskId),
      );
      if (!anyCompFailed) {
        engine.runtime.status = "compensated";
        record("WORKFLOW_COMPENSATED", null, {});
      }
    }
  }
}

/**
 * Advance one tick of the scheduler. The caller is responsible for having
 * incremented the clock. Returns nothing; all effects land on the session.
 */
export function scheduleTick(session: WorkflowSession): void {
  const engine = session.engine;
  const record = makeRecorder(session);
  const current = engine.runtime.currentTick;

  // Phase A: advance progress of running / compensating tasks.
  for (const tr of Object.values(engine.runtime.tasks)) {
    if (tr.status === "running" || tr.status === "compensating") {
      tr.progressTicks += 1;
      record("TASK_PROGRESS", tr.taskId, {
        progressTicks: tr.progressTicks,
        attempt: tr.attempt,
      });
    }
  }

  // Phase B: complete tasks whose progress reached its duration.
  for (const tr of Object.values(engine.runtime.tasks)) {
    if (tr.status === "running") {
      const def = indexFor(session, tr.taskId);
      if (tr.progressTicks >= def.durationTicks) {
        completeNormalAttempt(session, tr, record);
      }
    } else if (tr.status === "compensating") {
      const def = indexFor(session, tr.taskId);
      if (tr.progressTicks >= def.durationTicks) {
        completeCompensationAttempt(session, tr, record);
      }
    }
  }

  // Phase C: timeout tasks that are still running / compensating.
  for (const tr of Object.values(engine.runtime.tasks)) {
    if (tr.status !== "running" && tr.status !== "compensating") continue;
    const def = indexFor(session, tr.taskId);
    if (def.timeoutTicks === null) continue;
    if (
      tr.currentAttemptStartedTick !== null &&
      current - tr.currentAttemptStartedTick >= def.timeoutTicks
    ) {
      timeoutAttempt(session, tr, record);
    }
  }

  // Phase D: activate retries whose wait has elapsed.
  activateRetries(session, record);

  // Phase E: pending -> ready / blocked.
  updatePendingTasks(session, record);

  // Phase F: scheduling.
  if (engine.runtime.status === "compensating") {
    scheduleCompensationTasks(session, record);
  } else if (engine.runtime.status === "running") {
    scheduleNormalTasks(session, record);
  }

  // Phase G: terminal detection.
  checkTerminal(session, record);

  // Update derived concurrency metric from the immutable event log so that a
  // live run and an event replay always agree.
  engine.metrics.maxConcurrentObserved = computeMaxConcurrent(
    session.definition,
    session.events,
    engine.runtime.currentTick,
  );
}
