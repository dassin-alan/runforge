import { selectWorkflowMetrics } from "../metrics/selectors.js";
import type { WorkflowSession } from "../domain/workflow.js";

const METRIC_LABELS: Record<string, string> = {
  tick: "Tick",
  workflowStatus: "Workflow Status",
  taskTotal: "Task Total",
  pending: "Pending",
  ready: "Ready",
  running: "Running",
  waitingRetry: "Waiting Retry",
  succeeded: "Succeeded",
  failed: "Failed",
  blocked: "Blocked",
  compensated: "Compensated",
  activeLocks: "Active Locks",
  retryCount: "Retry Count",
  timeoutCount: "Timeout Count",
  eventCount: "Event Count",
  snapshotCount: "Snapshot Count",
  restoreCount: "Restore Count",
  maxConcurrentObserved: "Max Concurrent Observed",
  totalExecutionTicks: "Total Execution Ticks",
};

export function MetricsPanel(props: { session: WorkflowSession }) {
  const m = selectWorkflowMetrics(props.session);
  return (
    <div className="metrics-grid" data-testid="metrics-panel">
      {Object.entries(m).map(([key, value]) => (
        <div
          key={key}
          className="metric"
          data-testid={`metric-${key}`}
          aria-label={METRIC_LABELS[key] ?? key}
        >
          <div className="metric-value mono">{String(value)}</div>
          <div className="metric-label">{METRIC_LABELS[key] ?? key}</div>
        </div>
      ))}
    </div>
  );
}
