import { executeCommand, errResult, okResult } from "../engine/commands.js";
import type { RunForgeFile, WorkflowSession } from "../domain/workflow.js";
import { validateRunForgeFile } from "../validation/validator.js";
import { replayWorkflowEvents } from "./replay.js";

export function exportRunForgeFile(session: WorkflowSession): RunForgeFile {
  return {
    schemaVersion: "1.0",
    definition: session.definition,
    events: session.events,
    snapshots: session.snapshots,
    settings: { ...session.settings },
  };
}

/**
 * Transactional import: the current workflow is left completely untouched if
 * validation fails. Only a fully valid file replaces the session, and the
 * imported engine state is reconstructed deterministically from its events.
 */
export function importRunForgeFile(
  session: WorkflowSession,
  input: unknown,
  commandId?: string,
) {
  const validation = validateRunForgeFile(input);
  if (!validation.ok || !validation.value) {
    return errResult(`invalid RunForge file: ${validation.errors.join("; ")}`);
  }
  const file = validation.value as RunForgeFile;

  return executeCommand(session, commandId, "import", () => {
    const engine = replayWorkflowEvents(file.definition, file.events);
    engine.runtime.snapshotCount = file.snapshots.length;
    session.definition = structuredClone(file.definition);
    session.engine = engine;
    session.events = structuredClone(file.events);
    session.snapshots = structuredClone(file.snapshots);
    session.settings = {
      autoRun: Boolean(file.settings.autoRun),
      tickIntervalMs: file.settings.tickIntervalMs,
    };
    session.crashed = false;
    return okResult({
      events: session.events.length,
      snapshots: session.snapshots.length,
    });
  });
}
