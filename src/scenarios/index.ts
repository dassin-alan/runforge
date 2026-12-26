import type {
  TaskBehavior,
  TaskDefinition,
  WorkflowDefinition,
} from "../domain/workflow.js";

export interface ScenarioDefinition {
  id: string;
  name: string;
  description: string;
  definition: WorkflowDefinition;
}

export function task(
  id: string,
  name: string,
  opts: Partial<TaskDefinition> & { dependsOn?: string[] } = {},
): TaskDefinition {
  return {
    id,
    name,
    dependsOn: opts.dependsOn ?? [],
    behavior: (opts.behavior as TaskBehavior) ?? "success",
    durationTicks: opts.durationTicks ?? 1,
    retryPolicy: opts.retryPolicy ?? {
      maxAttempts: 1,
      initialBackoffTicks: 0,
      multiplier: 1,
      maxBackoffTicks: 0,
    },
    timeoutTicks: opts.timeoutTicks ?? null,
    resourceLocks: opts.resourceLocks ?? [],
    compensationTaskId: opts.compensationTaskId ?? null,
  };
}

export function wf(
  id: string,
  name: string,
  tasks: TaskDefinition[],
  opts: Partial<WorkflowDefinition> = {},
): WorkflowDefinition {
  return {
    id,
    name,
    maxConcurrency: opts.maxConcurrency ?? 2,
    failurePolicy: (opts.failurePolicy as WorkflowDefinition["failurePolicy"]) ?? "stop",
    tasks,
  };
}

// Scenario 1 — Happy DAG: A → B, A → C, B,C → D, all success.
export const HAPPY_DAG: ScenarioDefinition = {
  id: "scenario-1-happy-dag",
  name: "Happy DAG",
  description:
    "A forks into B and C; D runs only after both complete. Everything succeeds.",
  definition: wf(
    "happy-dag",
    "Happy DAG",
    [
      task("A", "Compute A", { durationTicks: 2 }),
      task("B", "Compute B", { dependsOn: ["A"], durationTicks: 2 }),
      task("C", "Compute C", { dependsOn: ["A"], durationTicks: 2 }),
      task("D", "Merge D", { dependsOn: ["B", "C"], durationTicks: 2 }),
    ],
    { maxConcurrency: 2, failurePolicy: "continue-independent" },
  ),
};

// Scenario 2 — Retry Recovery: fail-once task recovers on attempt 2.
export const RETRY_RECOVERY: ScenarioDefinition = {
  id: "scenario-2-retry-recovery",
  name: "Retry Recovery",
  description: "fail-once task: attempt 1 fails, waits 2 ticks, attempt 2 succeeds.",
  definition: wf(
    "retry-recovery",
    "Retry Recovery",
    [
      task("A", "Flaky ingest", {
        behavior: "fail-once",
        durationTicks: 2,
        retryPolicy: {
          maxAttempts: 2,
          initialBackoffTicks: 2,
          multiplier: 1,
          maxBackoffTicks: 5,
        },
      }),
    ],
    { maxConcurrency: 1, failurePolicy: "continue-independent" },
  ),
};

// Scenario 3 — Backoff Ladder: backoff 1,2,3 then final failure.
export const BACKOFF_LADDER: ScenarioDefinition = {
  id: "scenario-3-backoff-ladder",
  name: "Backoff Ladder",
  description: "always-fail with maxAttempts=4, initial=1, multiplier=2, max=3 → delays 1,2,3.",
  definition: wf(
    "backoff-ladder",
    "Backoff Ladder",
    [
      task("A", "Explosive job", {
        behavior: "always-fail",
        durationTicks: 1,
        retryPolicy: {
          maxAttempts: 4,
          initialBackoffTicks: 1,
          multiplier: 2,
          maxBackoffTicks: 3,
        },
      }),
    ],
    { maxConcurrency: 1, failurePolicy: "stop" },
  ),
};

// Scenario 4 — Lock Contention: A/B share gpu, C uses database.
export const LOCK_CONTENTION: ScenarioDefinition = {
  id: "scenario-4-lock-contention",
  name: "Lock Contention",
  description: "maxConcurrency=3; A and B contend for gpu, C runs in parallel.",
  definition: wf(
    "lock-contention",
    "Lock Contention",
    [
      task("A", "GPU train", { resourceLocks: ["gpu"], durationTicks: 2 }),
      task("B", "GPU serve", { resourceLocks: ["gpu"], durationTicks: 2 }),
      task("C", "DB migrate", { resourceLocks: ["database"], durationTicks: 2 }),
    ],
    { maxConcurrency: 3, failurePolicy: "continue-independent" },
  ),
};

// Scenario 5 — Timeout then retry: both attempts time out, final failure.
export const TIMEOUT_RETRY: ScenarioDefinition = {
  id: "scenario-5-timeout-retry",
  name: "Timeout Then Retry",
  description: "duration=5, timeout=2, maxAttempts=2 → timeout, lock release, retry, final fail.",
  definition: wf(
    "timeout-retry",
    "Timeout Then Retry",
    [
      task("A", "Slow download", {
        durationTicks: 5,
        timeoutTicks: 2,
        resourceLocks: ["gpu"],
        retryPolicy: {
          maxAttempts: 2,
          initialBackoffTicks: 1,
          multiplier: 1,
          maxBackoffTicks: 3,
        },
      }),
    ],
    { maxConcurrency: 1, failurePolicy: "stop" },
  ),
};

// Scenario 6 — Continue Independent: A fails, B blocked, C/D continue.
export const CONTINUE_INDEPENDENT: ScenarioDefinition = {
  id: "scenario-6-continue-independent",
  name: "Continue Independent",
  description: "A → B, C → D. A permanently fails; B blocked; C/D finish; workflow fails.",
  definition: wf(
    "continue-independent",
    "Continue Independent",
    [
      task("A", "Broken writer", { behavior: "always-fail", durationTicks: 1 }),
      task("B", "Reader B", { dependsOn: ["A"], durationTicks: 2 }),
      task("C", "Healthy C", { durationTicks: 1 }),
      task("D", "Healthy D", { dependsOn: ["C"], durationTicks: 1 }),
    ],
    { maxConcurrency: 2, failurePolicy: "continue-independent" },
  ),
};

// Scenario 7 — Compensation: A succeeds, B succeeds, C fails → undo-B then undo-A.
export const COMPENSATION: ScenarioDefinition = {
  id: "scenario-7-compensation",
  name: "Compensation",
  description: "A then B succeed, C fails → compensate B before A (reverse completion order).",
  definition: wf(
    "compensation",
    "Compensation",
    [
      task("A", "Reserve A", { durationTicks: 1, compensationTaskId: "undo-A" }),
      task("B", "Reserve B", { dependsOn: ["A"], durationTicks: 1, compensationTaskId: "undo-B" }),
      task("C", "Commit C", { dependsOn: ["B"], behavior: "always-fail", durationTicks: 1 }),
      task("undo-A", "Undo A", { durationTicks: 1 }),
      task("undo-B", "Undo B", { durationTicks: 1 }),
    ],
    { maxConcurrency: 1, failurePolicy: "compensate" },
  ),
};

// Scenario 8 — Crash Recovery: long chain producing >=60 events and >=2 snapshots.
export const CRASH_RECOVERY: ScenarioDefinition = {
  id: "scenario-8-crash-recovery",
  name: "Crash Recovery",
  description:
    "7-task chain (duration 3 each) → 21 ticks, ~70 events, snapshots at 25 and 50.",
  definition: wf(
    "crash-recovery",
    "Crash Recovery",
    [
      task("A", "Stage A", { durationTicks: 3 }),
      task("B", "Stage B", { dependsOn: ["A"], durationTicks: 3 }),
      task("C", "Stage C", { dependsOn: ["B"], durationTicks: 3 }),
      task("D", "Stage D", { dependsOn: ["C"], durationTicks: 3 }),
      task("E", "Stage E", { dependsOn: ["D"], durationTicks: 3 }),
      task("F", "Stage F", { dependsOn: ["E"], durationTicks: 3 }),
      task("G", "Stage G", { dependsOn: ["F"], durationTicks: 3 }),
    ],
    { maxConcurrency: 1, failurePolicy: "continue-independent" },
  ),
};

export const SCENARIOS: ScenarioDefinition[] = [
  HAPPY_DAG,
  RETRY_RECOVERY,
  BACKOFF_LADDER,
  LOCK_CONTENTION,
  TIMEOUT_RETRY,
  CONTINUE_INDEPENDENT,
  COMPENSATION,
  CRASH_RECOVERY,
];

export function getScenario(id: string): ScenarioDefinition {
  const found = SCENARIOS.find((s) => s.id === id);
  if (!found) throw new Error(`unknown scenario "${id}"`);
  return found;
}
