# RunForge

[What happens when the recovery reply is lost?](docs/engineering.md) · [CI](https://github.com/dassin-alan/runforge/actions/workflows/ci.yml)

[简体中文](README.zh-CN.md) · [Architecture](ARCHITECTURE.md) · [Limits](EVIDENCE/known-limitations.md)

Step through a workflow one tick at a time. Watch resource locks, retries and compensation change the schedule, then restore a crashed run from its event log.

![Completed workflow](docs/happy-dag.png)

## Run locally

Node.js 24 · npm · http://localhost:5173

~~~sh
npm ci
npm run dev
~~~

## Console experiments

1. [Fail a task and inspect the tick at which it becomes eligible for a retry.](docs/retry-recovery.png)
2. [Make two tasks compete for one resource. Inspect the lock holder and wait queue.](docs/lock-contention.png)
3. [Interrupt a run and inspect recovery from the event log.](docs/crash-recovery.png)

~~~mermaid
flowchart LR
  DAG --> Scheduler --> Locks --> Tasks --> Events
  Events --> Recovery
  Snapshot --> Recovery
~~~

## Verification

~~~sh
npx playwright install chromium
npm run typecheck
npm test
npm run build
npm run test:e2e
npm run verify:benchmark
~~~

Stop the dev server first. The benchmark contacts the npm audit service, reruns the suites, captures screenshots and verifies a local ZIP. Keep generated logs and packages local.

This local simulator is for experiments. Use synthetic data.

## Core exports

All exports live behind `src/index.ts`. Signatures and file locations:

| Function | Location | Params | Returns |
|---|---|---|---|
| `validateWorkflowGraph` | `src/engine/graph.ts` | `WorkflowDefinition` | `{ ok, errors, cyclePath }` (full cycle path, e.g. `["A","B","C","A"]`) |
| `topologicalSort` | `src/engine/graph.ts` | `WorkflowDefinition` | `string[] \| null` (deterministic, natural id tie-break; `null` on cycle) |
| `createWorkflowRuntime` | `src/engine/stateMachine.ts` | `WorkflowDefinition` | `WorkflowRuntime` |
| `createWorkflowSession` | `src/engine/stateMachine.ts` | `WorkflowDefinition` | `WorkflowSession` (runtime + events + snapshots + idempotency state) |
| `startWorkflow` | `src/engine/control.ts` | `(session, commandId?)` | `CommandResult` (idempotent) |
| `pauseWorkflow` | `src/engine/control.ts` | `(session, commandId?)` | `CommandResult` |
| `resumeWorkflow` | `src/engine/control.ts` | `(session, commandId?)` | `CommandResult` |
| `cancelWorkflow` | `src/engine/control.ts` | `(session, commandId?)` | `CommandResult` |
| `advanceWorkflowTick` | `src/engine/tick.ts` | `(session, tickCommandId?)` | `CommandResult` — same `tickCommandId` twice advances exactly once |
| `calculateBackoff` | `src/engine/retry.ts` | `(attempt, RetryPolicy)` | integer tick delay, capped by `maxBackoffTicks` |
| `tryAcquireLocks` | `src/engine/locks.ts` | `(engine, taskId, tasks)` | `boolean` — atomic all-or-nothing |
| `releaseTaskLocks` | `src/engine/locks.ts` | `(engine, taskId)` | `string[]` (released locks) |
| `startCompensation` | `src/engine/compensation.ts` | `(engine, definition)` | `string[]` (queue, reverse completion order) |
| `appendWorkflowEvent` | `src/domain/events.ts` | `(runtime, events, type, taskId, payload)` | `WorkflowEvent` |
| `replayWorkflowEvents` | `src/persistence/replay.ts` | `(definition, events)` | `EngineState` — deterministic, emits no events |
| `createWorkflowSnapshot` | `src/persistence/snapshot.ts` | `(session)` | `WorkflowSnapshot` |
| `restoreWorkflow` | `src/persistence/recovery.ts` | `(session, commandId?)` | `CommandResult` |
| `simulateCrash` | `src/persistence/recovery.ts` | `(session)` | `void` |
| `validateRunForgeFile` | `src/validation/validator.ts` | `unknown` | `ValidationResult<RunForgeFile>` — never throws |
| `selectWorkflowMetrics` | `src/metrics/selectors.ts` | `(session)` | `WorkflowMetrics` |

## File layout

```
src/
├─ domain/        types + event log            (workflow.ts, task.ts, events.ts)
├─ engine/        graph, scheduler, stateMachine, retry, locks, compensation,
│                 tick, commands, priority, clock, concurrency
├─ persistence/   eventLog, replay, snapshot, recovery, transfer
├─ validation/    validator.ts
├─ metrics/       selectors.ts
├─ scenarios/     8 challenge scenarios
├─ components/    React UI components
├─ App.tsx        console wiring
└─ tests/         Vitest unit tests and recovery counterexamples
e2e/              22 Playwright tests
scripts/          verify-benchmark.mjs, package-submission.mjs, run-evidence.mjs
EVIDENCE/         environment, logs, screenshots, hidden-risk-review
```

## Deterministic virtual clock

Core execution is driven by `currentTick`; each applied `advanceWorkflowTick`
increments the clock by exactly `1` (`src/engine/clock.ts`). `Date.now()`,
`setTimeout`, `setInterval` and `performance.now()` are never used to decide
core execution behavior (the React console may *schedule* UI auto-step ticks,
but the engine itself never consults a wall clock).

## Timing semantics

A task that starts during phase-F of tick `S` (progress `0`) reaches
`progress = d` at tick `S + d` and completes/fails then. A timeout fires when
`currentTick - currentAttemptStartedTick >= timeoutTicks`. Backoff delay is
`min(initial * multiplier^(attempt-1), max)` in integer ticks.

## Resource locks

Locks are exclusive and acquired atomically: a task either obtains **all** of
its `resourceLocks` or **none** (`tryAcquireLocks`). Locks are released on
`success`, `failure`, `timeout` and `cancel`.

## Snapshots & recovery

A snapshot is created automatically every 25 events. The snapshot checksum
covers the complete recoverable state (runtime, engine, processed command ids,
event sequence). Restore reports the latest valid snapshot, if any.
The engine reconstructs the runtime from the full event log in all cases.

## Command idempotency

Use a unique command ID for each request and reuse it on retry. A repeated
recovery returns the original receipt without adding an event. Recovery IDs
survive event replay. An import receipt is cached in the current session
only. See the [delivery experiment](docs/engineering.md).

## Provenance and licensing

OpenCode / DeepSeek V4 Flash · Adapted from a deterministic engine benchmark. The original package identifier is retained. No open-source license has been granted for the project code. Dependencies retain their respective licenses.

## Local scheduling bridge

The standalone receipt adapter separates unknown outcomes from known failures. It returns a logical backoff for retryable failures and caps the delay at 64 ticks. This adapter is independent of the browser simulation.

~~~sh
node bridge/test.cjs
~~~

[AgentDeck integration](https://github.com/dassin-alan/agentdeck)
