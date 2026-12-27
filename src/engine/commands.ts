import type {
  CommandResult,
  WorkflowSession,
} from "../domain/workflow.js";

let counter = 0;

export function generateCommandId(): string {
  counter += 1;
  return `cmd-${counter}`;
}

/**
 * Idempotent command execution. A command id that was already processed is
 * answered from the cached first result and performs no side effects.
 */
export function executeCommand(
  session: WorkflowSession,
  commandId: string | undefined,
  kind: string,
  fn: (commandId: string) => CommandResult,
): CommandResult {
  const id = commandId ?? generateCommandId();
  const engine = session.engine;
  if (engine.processedCommandIds.includes(id)) {
    const cached = engine.commandResults[id];
    if (cached) {
      return { ...cached, fromCache: true, applied: false };
    }
    return {
      ok: true,
      applied: false,
      fromCache: true,
      payload: { kind, message: "already processed" },
    };
  }
  const result = fn(id);
  if (result.ok && result.applied) {
    // Import and restore can replace the engine while the command runs.
    const target = session.engine;
    if (!target.processedCommandIds.includes(id)) target.processedCommandIds.push(id);
    target.commandResults[id] = result;
  }
  return result;
}

export function okResult(payload?: unknown): CommandResult {
  return { ok: true, applied: true, payload };
}

export function errResult(error: string): CommandResult {
  return { ok: false, applied: false, error };
}
