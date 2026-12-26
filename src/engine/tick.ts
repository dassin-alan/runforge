import type { WorkflowSession } from "../domain/workflow.js";
import { executeCommand, errResult, okResult } from "./commands.js";
import { scheduleTick } from "./scheduler.js";
import { makeRecorder } from "./scheduler.js";
import { computeMaxConcurrent } from "./concurrency.js";

/**
 * Advance the workflow by exactly one tick. Passing the same tickCommandId
 * twice only advances once (the second call returns the cached first result).
 */
export function advanceWorkflowTick(
  session: WorkflowSession,
  tickCommandId?: string,
) {
  return executeCommand(session, tickCommandId, "tick", (id) => {
    const runtime = session.engine.runtime;
    if (session.crashed) return errResult("workflow runtime was crashed");
    const status = runtime.status;
    if (status !== "running" && status !== "compensating") {
      return errResult(`cannot tick in status "${status}"`);
    }
    runtime.currentTick += 1;
    scheduleTick(session);
    session.engine.metrics.totalExecutionTicks += 1;
    makeRecorder(session)("TICK_ADVANCED", null, {
      commandId: id,
      tick: runtime.currentTick,
    });
    session.engine.metrics.maxConcurrentObserved = computeMaxConcurrent(
      session.definition,
      session.events,
      runtime.currentTick,
    );
    return okResult({ tick: runtime.currentTick });
  });
}
