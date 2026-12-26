import type { WorkflowSession } from "../domain/workflow.js";
import { executeCommand, errResult, okResult } from "./commands.js";
import { makeRecorder } from "./scheduler.js";
import { releaseTaskLocks } from "./locks.js";
import { createWorkflowSession, createEngineState } from "./stateMachine.js";

/**
 * Start an idle workflow. Idempotent per command id.
 */
export function startWorkflow(session: WorkflowSession, commandId?: string) {
  return executeCommand(session, commandId, "start", (id) => {
    const runtime = session.engine.runtime;
    if (session.crashed) return errResult("workflow runtime was crashed");
    if (runtime.status !== "idle") {
      return errResult(`cannot start workflow in status "${runtime.status}"`);
    }
    runtime.status = "running";
    makeRecorder(session)("WORKFLOW_STARTED", null, { commandId: id });
    return okResult({ workflowId: runtime.workflowId });
  });
}

export function pauseWorkflow(session: WorkflowSession, commandId?: string) {
  return executeCommand(session, commandId, "pause", (id) => {
    const runtime = session.engine.runtime;
    if (session.crashed) return errResult("workflow runtime was crashed");
    if (runtime.status !== "running") {
      return errResult(`cannot pause workflow in status "${runtime.status}"`);
    }
    runtime.status = "paused";
    makeRecorder(session)("WORKFLOW_PAUSED", null, { commandId: id });
    return okResult({});
  });
}

export function resumeWorkflow(session: WorkflowSession, commandId?: string) {
  return executeCommand(session, commandId, "resume", (id) => {
    const runtime = session.engine.runtime;
    if (session.crashed) return errResult("workflow runtime was crashed");
    if (runtime.status !== "paused") {
      return errResult(`cannot resume workflow in status "${runtime.status}"`);
    }
    runtime.status = "running";
    makeRecorder(session)("WORKFLOW_RESUMED", null, { commandId: id });
    return okResult({});
  });
}

export function cancelWorkflow(session: WorkflowSession, commandId?: string) {
  return executeCommand(session, commandId, "cancel", (id) => {
    const engine = session.engine;
    const runtime = engine.runtime;
    if (session.crashed) return errResult("workflow runtime was crashed");
    const status = runtime.status;
    if (status !== "running" && status !== "paused" && status !== "compensating") {
      return errResult(`cannot cancel workflow in status "${status}"`);
    }
    const record = makeRecorder(session);
    for (const tr of Object.values(runtime.tasks)) {
      if (tr.status === "running" || tr.status === "compensating") {
        const released = releaseTaskLocks(engine, tr.taskId);
        if (released.length > 0) {
          record("LOCK_RELEASED", tr.taskId, { locks: released });
        }
      }
    }
    for (const tr of Object.values(runtime.tasks)) {
      if (
        tr.status === "pending" ||
        tr.status === "ready" ||
        tr.status === "waiting-retry" ||
        tr.status === "running" ||
        tr.status === "compensating"
      ) {
        tr.status = "cancelled";
        tr.finishedTick = runtime.currentTick;
        record("TASK_CANCELLED", tr.taskId, {});
      }
    }
    runtime.status = "cancelled";
    makeRecorder(session)("WORKFLOW_CANCELLED", null, { commandId: id });
    return okResult({});
  });
}

/**
 * Reset the session back to a fresh idle state for the same definition.
 */
export function resetWorkflow(session: WorkflowSession): WorkflowSession {
  const fresh = createWorkflowSession(session.definition);
  fresh.settings = { ...session.settings };
  return fresh;
}

/**
 * Replace the session with a fresh one running the given definition.
 */
export function loadScenarioIntoSession(
  definition: import("../domain/workflow.js").WorkflowDefinition,
): WorkflowSession {
  return createWorkflowSession(definition);
}

export function createFreshEngineFromDefinition(
  definition: import("../domain/workflow.js").WorkflowDefinition,
) {
  return createEngineState(definition);
}
