/**
 * Domain model for RunForge.
 *
 * Everything is deterministic and driven by a virtual clock (ticks). No wall
 * clock, no timers, no randomness decide core execution behavior.
 */

export type TaskBehavior = "success" | "fail-once" | "always-fail" | "sleep";

export interface RetryPolicy {
  maxAttempts: number;
  initialBackoffTicks: number;
  multiplier: number;
  maxBackoffTicks: number;
}

export interface TaskDefinition {
  id: string;
  name: string;
  dependsOn: string[];
  behavior: TaskBehavior;
  durationTicks: number;
  retryPolicy: RetryPolicy;
  timeoutTicks: number | null;
  resourceLocks: string[];
  compensationTaskId: string | null;
}

export type FailurePolicy = "stop" | "continue-independent" | "compensate";

export interface WorkflowDefinition {
  id: string;
  name: string;
  maxConcurrency: number;
  failurePolicy: FailurePolicy;
  tasks: TaskDefinition[];
}

export type TaskRuntimeStatus =
  | "pending"
  | "ready"
  | "running"
  | "waiting-retry"
  | "succeeded"
  | "failed"
  | "blocked"
  | "cancelled"
  | "compensating"
  | "compensated";

export interface TaskRuntime {
  taskId: string;
  status: TaskRuntimeStatus;
  attempt: number;
  startedTick: number | null;
  finishedTick: number | null;
  currentAttemptStartedTick: number | null;
  nextRetryTick: number | null;
  progressTicks: number;
  failureReason: string | null;
}

export type WorkflowStatus =
  | "idle"
  | "running"
  | "paused"
  | "succeeded"
  | "failed"
  | "compensating"
  | "compensated"
  | "cancelled";

export interface WorkflowRuntime {
  workflowId: string;
  status: WorkflowStatus;
  currentTick: number;
  tasks: Record<string, TaskRuntime>;
  activeLocks: Record<string, string>;
  eventSequence: number;
  snapshotCount: number;
}

export interface EngineMetrics {
  retryCount: number;
  timeoutCount: number;
  restoreCount: number;
  maxConcurrentObserved: number;
  totalExecutionTicks: number;
}

/**
 * Full engine state. Everything needed to continue execution from this point.
 */
export interface EngineState {
  runtime: WorkflowRuntime;
  processedCommandIds: string[];
  taskWaitingTicks: Record<string, number>;
  dependencyDepth: Record<string, number>;
  completionOrder: string[];
  compensationQueue: string[];
  metrics: EngineMetrics;
  commandResults: Record<string, CommandResult>;
}

export interface CommandResult {
  ok: boolean;
  applied: boolean;
  error?: string;
  payload?: unknown;
  fromCache?: boolean;
}

export interface WorkflowSession {
  definition: WorkflowDefinition;
  engine: EngineState;
  events: WorkflowEvent[];
  snapshots: WorkflowSnapshot[];
  settings: { autoRun: boolean; tickIntervalMs: number };
  crashed: boolean;
}

export const WORKFLOW_EVENT_TYPES = [
  "WORKFLOW_STARTED",
  "WORKFLOW_PAUSED",
  "WORKFLOW_RESUMED",
  "WORKFLOW_CANCELLED",
  "WORKFLOW_SUCCEEDED",
  "WORKFLOW_FAILED",
  "WORKFLOW_COMPENSATING",
  "WORKFLOW_COMPENSATED",
  "TASK_READY",
  "TASK_STARTED",
  "TASK_PROGRESS",
  "TASK_SUCCEEDED",
  "TASK_ATTEMPT_FAILED",
  "TASK_RETRY_SCHEDULED",
  "TASK_TIMED_OUT",
  "TASK_FAILED",
  "TASK_BLOCKED",
  "TASK_CANCELLED",
  "LOCK_ACQUIRED",
  "LOCK_RELEASED",
  "COMPENSATION_STARTED",
  "COMPENSATION_SUCCEEDED",
  "COMPENSATION_FAILED",
  "SNAPSHOT_CREATED",
  "RECOVERY_COMPLETED",
  "TICK_ADVANCED",
] as const;

export type WorkflowEventType = (typeof WORKFLOW_EVENT_TYPES)[number];

export interface WorkflowEvent {
  eventId: string;
  sequence: number;
  workflowId: string;
  tick: number;
  type: WorkflowEventType;
  taskId: string | null;
  payload: unknown;
}

export interface WorkflowSnapshot {
  workflowId: string;
  eventSequence: number;
  runtime: WorkflowRuntime;
  processedCommandIds: string[];
  engine: EngineState;
  checksum: string;
}

export interface RunForgeFile {
  schemaVersion: "1.0";
  definition: WorkflowDefinition;
  events: WorkflowEvent[];
  snapshots: WorkflowSnapshot[];
  settings: { autoRun: boolean; tickIntervalMs: number };
}
