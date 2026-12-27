import { createEngineState } from "../engine/stateMachine.js";
import { executeCommand, errResult, okResult } from "../engine/commands.js";
import { appendWorkflowEvent } from "../domain/events.js";
import type { WorkflowSession } from "../domain/workflow.js";
import { isValidSnapshot, sortSnapshots } from "./snapshot.js";
import { replayWorkflowEvents } from "./replay.js";
import { createWorkflowSnapshot } from "./snapshot.js";

/**
 * Simulate a crash: delete the in-memory runtime state. The immutable event
 * log and the snapshots are preserved.
 */
export function simulateCrash(session: WorkflowSession): void {
  session.engine = createEngineState(session.definition);
  session.engine.runtime.status = "idle";
  session.crashed = true;
}

export interface RestoreResult {
  ok: boolean;
  applied: boolean;
  error?: string;
  source: "snapshot" | "full-replay" | "none";
  snapshotEventSequence: number | null;
  crashPointEvents: number;
}

/**
 * Report the newest valid snapshot for diagnostics. Reconstruct state from
 * the full event log, including receipts for completed recovery commands.
 */
export function restoreWorkflow(session: WorkflowSession, commandId?: string) {
  return executeCommand(session, commandId, "restore", (id) => {
    if (session.events.length === 0) {
      session.engine = createEngineState(session.definition);
      session.crashed = false;
      return {
        ok: true,
        applied: true,
        payload: {
          source: "none",
          snapshotEventSequence: null,
          crashPointEvents: 0,
        },
      };
    }

    const ordered = sortSnapshots(session.snapshots);
    let best: (typeof ordered)[number] | null = null;
    for (let i = ordered.length - 1; i >= 0; i--) {
      if (isValidSnapshot(ordered[i]!)) {
        best = ordered[i]!;
        break;
      }
    }

    const engine = replayWorkflowEvents(session.definition, session.events);
    engine.runtime.snapshotCount = session.snapshots.length;
    session.engine = engine;
    session.crashed = false;
    // After a crash only the replayed log knows which requests already ran.
    // Recover memory without recording a second completion for a lost reply.
    if (engine.processedCommandIds.includes(id)) {
      return { ...engine.commandResults[id]!, fromCache: true, applied: false };
    }
    session.engine.metrics.restoreCount += 1;

    const result: RestoreResult = {
      ok: true,
      applied: true,
      source: best ? "snapshot" : "full-replay",
      snapshotEventSequence: best ? best.eventSequence : null,
      crashPointEvents: session.events.length,
    };

    appendWorkflowEvent(
      session.engine.runtime,
      session.events,
      "RECOVERY_COMPLETED",
      null,
      {
        commandId: id,
        source: result.source,
        snapshotEventSequence: result.snapshotEventSequence,
        crashPointEvents: result.crashPointEvents,
      },
    );
    if (session.events.length % 25 === 0) {
      createWorkflowSnapshot(session);
    }
    return okResult(result);
  });
}

export function restoreWorkflowSilent(session: WorkflowSession) {
  const r = restoreWorkflow(session, `restore-${session.events.length}`);
  if (!r.ok) return errResult(r.error ?? "restore failed");
  return r;
}

export function crashAndRestore(
  session: WorkflowSession,
  commandId?: string,
) {
  simulateCrash(session);
  return restoreWorkflow(session, commandId);
}
