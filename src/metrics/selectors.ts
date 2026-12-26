import type { WorkflowSession } from "../domain/workflow.js";

export interface WorkflowMetrics {
  tick: number;
  workflowStatus: string;
  taskTotal: number;
  pending: number;
  ready: number;
  running: number;
  waitingRetry: number;
  succeeded: number;
  failed: number;
  blocked: number;
  compensated: number;
  activeLocks: number;
  retryCount: number;
  timeoutCount: number;
  eventCount: number;
  snapshotCount: number;
  restoreCount: number;
  maxConcurrentObserved: number;
  totalExecutionTicks: number;
}

/**
 * Single unified selector for every metric shown in the UI.
 */
export function selectWorkflowMetrics(session: WorkflowSession): WorkflowMetrics {
  const engine = session.engine;
  const runtime = engine.runtime;
  const counts = {
    pending: 0,
    ready: 0,
    running: 0,
    waitingRetry: 0,
    succeeded: 0,
    failed: 0,
    blocked: 0,
    compensated: 0,
  };
  for (const tr of Object.values(runtime.tasks)) {
    if (tr.status === "pending") counts.pending++;
    else if (tr.status === "ready") counts.ready++;
    else if (tr.status === "running") counts.running++;
    else if (tr.status === "waiting-retry") counts.waitingRetry++;
    else if (tr.status === "succeeded") counts.succeeded++;
    else if (tr.status === "failed") counts.failed++;
    else if (tr.status === "blocked") counts.blocked++;
    else if (tr.status === "compensated") counts.compensated++;
  }
  return {
    tick: runtime.currentTick,
    workflowStatus: runtime.status,
    taskTotal: Object.keys(runtime.tasks).length,
    pending: counts.pending,
    ready: counts.ready,
    running: counts.running,
    waitingRetry: counts.waitingRetry,
    succeeded: counts.succeeded,
    failed: counts.failed,
    blocked: counts.blocked,
    compensated: counts.compensated,
    activeLocks: Object.keys(runtime.activeLocks).length,
    retryCount: engine.metrics.retryCount,
    timeoutCount: engine.metrics.timeoutCount,
    eventCount: session.events.length,
    snapshotCount: session.snapshots.length,
    restoreCount: engine.metrics.restoreCount,
    maxConcurrentObserved: engine.metrics.maxConcurrentObserved,
    totalExecutionTicks: engine.metrics.totalExecutionTicks,
  };
}
