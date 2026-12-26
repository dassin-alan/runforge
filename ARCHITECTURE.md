# Architecture

Submission: `opencode-deepseek-v4flash-runforge`

## Overview

RunForge is split into four independent layers. Everything is deterministic:
the engine never reads the wall clock, and the same sequence of commands
(`start`, `pause`, `resume`, `cancel`, `advanceWorkflowTick`, ...) always
produces the same event log, the same final state, and the same metrics.

```
        ┌────────────────────────────────────────────────────────┐
        │                       React Console                   │
        │   ControlBar / DAG (SVG) / TaskTable / Metrics /       │
        │   EventTimeline / Locks                                │
        └───────────────┬────────────────────────────────────────┘
                        │ commands + session (immutable replace)
        ┌───────────────▼────────────────────────────────────────┐
        │                    engine/                             │
        │  graph ── scheduler ── stateMachine ── retry           │
        │        └────── locks ── compensation ── tick ── clock  │
        └───────┬──────────────────────────────┬─────────────────┘
                │ events                       │ snapshots
        ┌───────▼──────────────┐   ┌───────────▼─────────────────┐
        │   persistence/       │   │  validation/ + metrics/     │
        │  eventLog · replay   │   │  validator.ts · selectors   │
        │  snapshot · recovery │   └─────────────────────────────┘
        └──────────────────────┘
```

## Domain (`src/domain`)

Pure types: `WorkflowDefinition`, `TaskDefinition`, `TaskRuntime`,
`WorkflowRuntime`, `EngineState`, `WorkflowEvent`, `WorkflowSnapshot`,
`RunForgeFile`, and the append-only event log helper. A `WorkflowSession`
bundles the definition, the engine state, the event log, the snapshots, the
settings and a `crashed` flag — it is the single value threaded through every
operation.

## Engine (`src/engine`)

- `graph.ts` — `validateWorkflowGraph` (duplicate ids, missing deps, self
  deps, full cycle paths via DFS with colors), `topologicalSort` (Kahn + a
  natural-order priority queue), `computeDependencyDepth`, `computeDescendants`.
- `clock.ts` — the deterministic virtual clock (`tick += 1`).
- `retry.ts` — integer exponential backoff capped by `maxBackoffTicks`.
- `locks.ts` — `tryAcquireLocks` (atomic all-or-nothing) and
  `releaseTaskLocks`.
- `priority.ts` — deterministic ready-task ordering: waiting ticks (desc),
  dependency depth (desc), natural id (asc).
- `compensation.ts` — builds the compensation queue in reverse completion
  order.
- `scheduler.ts` — the heart. One `scheduleTick` runs ordered phases:
  1. progress running/compensating tasks
  2. complete tasks whose progress reached `durationTicks`
  3. time out still-running tasks past `timeoutTicks`
  4. activate retries whose `nextRetryTick` arrived
  5. move `pending → ready / blocked` based on dependency outcomes
  6. schedule ready normal tasks (or compensation tasks) within
     `maxConcurrency` after atomic lock acquisition
  7. detect terminal states and apply failure policies
- `commands.ts` — idempotent command execution with a result cache keyed by
  `commandId`.
- `tick.ts` — `advanceWorkflowTick` (idempotent per `tickCommandId`).
- `control.ts` — `start/pause/resume/cancel/reset`.
- `concurrency.ts` — `computeMaxConcurrent` derived from the event log so that
  live runs and replays always agree.

### Failure policies

- `stop` — first final failure fails the workflow; unstarted tasks are
  blocked, running tasks cancelled.
- `continue-independent` — descendants of the failed task are blocked;
  independent branches continue until everything runnable has terminated.
- `compensate` — normal scheduling stops and compensation runs in reverse
  completion order; compensation tasks honor `resourceLocks`,
  `maxConcurrency`, `timeoutTicks` and `retryPolicy`.

## Persistence (`src/persistence`)

- `eventLog` — every state change is appended as an immutable event with a
  strictly increasing sequence from 1.
- `snapshot.ts` — FNV-1a-64 checksum over a canonical (sorted-key) JSON of the
  whole recoverable state; `createWorkflowSnapshot` is called automatically
  every 25 events.
- `replay.ts` — `replayWorkflowEvents` deterministically reconstructs the full
  `EngineState` from the event log (task states, attempts, locks, waiting
  ticks, queues, metrics, processed command ids). Calling it never mutates the
  log and produces no new events.
- `recovery.ts` — `simulateCrash` deletes the in-memory runtime while keeping
  the event log and snapshots; `restoreWorkflow` restores the latest valid
  snapshot + trailing events, falls back to older snapshots, then to a full
  replay, and always ends at the exact pre-crash state.
- `transfer.ts` — `exportRunForgeFile` / `importRunForgeFile`; import is
  transactional (a failed import leaves the current workflow untouched).

## Validation (`src/validation/validator.ts`)

`validateRunForgeFile(input: unknown)` never throws. It checks the root,
`schemaVersion === "1.0"`, the workflow graph (via `validateWorkflowGraph`),
every task field, the event array (null entries, duplicate ids, sequence
continuity, tick validity, known types, task references, payload shape),
snapshot checksums, and settings.

## Metrics (`src/metrics/selectors.ts`)

`selectWorkflowMetrics(session)` is the single source of truth for the 19
metrics shown by the UI (tick, status, task counts per state, active locks,
retries, timeouts, event/snapshot/restore counts, max concurrency observed,
total execution ticks).

## UI (`src/App.tsx` + `src/components`)

Native CSS, no UI frameworks. The console supports Load Scenario, Start,
Pause, Resume, Step Tick, Cancel, Crash, Restore, Export, Import, Reset, and a
"Corrupt Snapshot" testing utility. The DAG is hand-rolled SVG with
depth-layered columns. Every metric, task row, event row and DAG node carries
`data-testid` / `aria-label` attributes. State is updated by replacing the
session with a deep clone so React re-renders deterministically.
