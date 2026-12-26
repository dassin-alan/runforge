import { WORKFLOW_EVENT_TYPES } from "../domain/workflow.js";
import type {
  RunForgeFile,
  WorkflowEvent,
  WorkflowSnapshot,
} from "../domain/workflow.js";
import { validateWorkflowGraph } from "../engine/graph.js";
import { checksumOf, stableStringify } from "../persistence/snapshot.js";

export interface ValidationResult<T> {
  ok: boolean;
  value?: T;
  errors: string[];
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value);
}

const EVENT_TYPE_SET = new Set<string>(WORKFLOW_EVENT_TYPES);

function snapshotChecksumValid(snapshot: WorkflowSnapshot): boolean {
  try {
    const { checksum, ...rest } = snapshot;
    return checksumOf(rest) === checksum;
  } catch {
    return false;
  }
}

/**
 * Validate a RunForgeFile. Never throws on unknown input; every problem is
 * reported as a string error.
 */
export function validateRunForgeFile(input: unknown): ValidationResult<RunForgeFile> {
  try {
    return validateRunForgeFileInner(input);
  } catch (err) {
    return {
      ok: false,
      errors: [`unexpected validation error: ${String(err)}`],
    };
  }
}

function validateRunForgeFileInner(input: unknown): ValidationResult<RunForgeFile> {
  const errors: string[] = [];
  if (input === null || !isObject(input)) {
    return { ok: false, errors: ["root must be an object"] };
  }
  if (input.schemaVersion !== "1.0") {
    errors.push(`schemaVersion must be exactly "1.0" (got ${JSON.stringify(input.schemaVersion)})`);
  }
  if (input.definition === null || !isObject(input.definition)) {
    errors.push("definition must be an object");
    return { ok: false, errors };
  }

  const definition = input.definition as unknown as RunForgeFile["definition"];
  if (typeof definition.id !== "string" || definition.id.length === 0) {
    errors.push("definition.id must be a non-empty string");
  }
  if (typeof definition.name !== "string") {
    errors.push("definition.name must be a string");
  }
  if (
    !isInteger(definition.maxConcurrency) ||
    definition.maxConcurrency < 1 ||
    definition.maxConcurrency > 8
  ) {
    errors.push("definition.maxConcurrency must be an integer in [1,8]");
  }
  if (!Array.isArray(definition.tasks)) {
    errors.push("definition.tasks must be an array");
  } else {
    const graph = validateWorkflowGraph(definition);
    errors.push(...graph.errors.map((e) => `definition: ${e}`));
  }

  // events
  if (!Array.isArray(input.events)) {
    errors.push("events must be an array");
  } else {
    const seenEventIds = new Set<string>();
    let expectedSequence = 1;
    for (let i = 0; i < input.events.length; i++) {
      const raw = input.events[i];
      const tag = `events[${i}]`;
      if (raw === null || !isObject(raw)) {
        errors.push(`${tag} must be an object (null event found)`);
        continue;
      }
      const ev = raw as unknown as WorkflowEvent;
      if (typeof ev.eventId !== "string" || ev.eventId.length === 0) {
        errors.push(`${tag}.eventId must be a non-empty string`);
      } else if (seenEventIds.has(ev.eventId)) {
        errors.push(`${tag}.eventId "${ev.eventId}" is duplicated`);
      }
      seenEventIds.add(ev.eventId);
      if (!isInteger(ev.sequence) || ev.sequence < 1) {
        errors.push(`${tag}.sequence must be a positive integer`);
      } else if (ev.sequence !== expectedSequence) {
        errors.push(
          `${tag}.sequence must be strictly increasing starting at 1 (expected ${expectedSequence}, got ${ev.sequence})`,
        );
      }
      if (ev.sequence === expectedSequence) expectedSequence++;
      if (!isInteger(ev.tick) || ev.tick < 0) {
        errors.push(`${tag}.tick must be a non-negative integer`);
      }
      if (typeof ev.workflowId !== "string") {
        errors.push(`${tag}.workflowId must be a string`);
      }
      if (!EVENT_TYPE_SET.has(String(ev.type))) {
        errors.push(`${tag}.type "${String(ev.type)}" is not a known event type`);
      }
      if (ev.taskId !== null && typeof ev.taskId !== "string") {
        errors.push(`${tag}.taskId must be null or a string`);
      }
      if (
        typeof ev.taskId === "string" &&
        Array.isArray(definition.tasks) &&
        !definition.tasks.some((t) => t !== null && typeof t === "object" && (t as { id?: string }).id === ev.taskId)
      ) {
        errors.push(`${tag}.taskId "${ev.taskId}" references an unknown task`);
      }
      if (ev.payload !== null && !isObject(ev.payload)) {
        errors.push(`${tag}.payload must be an object or null`);
      }
    }
  }

  // snapshots
  if (!Array.isArray(input.snapshots)) {
    errors.push("snapshots must be an array");
  } else {
    const sorted = [...input.snapshots].sort(
      (a: unknown, b: unknown) => {
        const aSeq = (a as { eventSequence?: number }).eventSequence ?? -1;
        const bSeq = (b as { eventSequence?: number }).eventSequence ?? -1;
        return aSeq - bSeq;
      },
    );
    let prevSeq = -1;
    for (let i = 0; i < sorted.length; i++) {
      const snap = sorted[i] as unknown;
      const tag = `snapshots[${i}]`;
      if (snap === null || !isObject(snap)) {
        errors.push(`${tag} must be an object`);
        continue;
      }
      const s = snap as unknown as WorkflowSnapshot;
      if (typeof s.workflowId !== "string") {
        errors.push(`${tag}.workflowId must be a string`);
      }
      if (!isInteger(s.eventSequence) || s.eventSequence < 0) {
        errors.push(`${tag}.eventSequence must be a non-negative integer`);
      } else {
        if (s.eventSequence <= prevSeq) {
          errors.push(`${tag}.eventSequence must be strictly increasing`);
        }
        prevSeq = s.eventSequence;
        if (Array.isArray(input.events) && s.eventSequence > input.events.length) {
          errors.push(`${tag}.eventSequence exceeds the number of events`);
        }
      }
      if (s.runtime === null || !isObject(s.runtime)) {
        errors.push(`${tag}.runtime must be an object`);
      } else {
        const rt = s.runtime as Record<string, unknown>;
        if (typeof rt.workflowId !== "string") {
          errors.push(`${tag}.runtime.workflowId must be a string`);
        }
        if (!isObject(rt.tasks)) {
          errors.push(`${tag}.runtime.tasks must be an object`);
        }
        if (!isObject(rt.activeLocks)) {
          errors.push(`${tag}.runtime.activeLocks must be an object`);
        }
      }
      if (!Array.isArray(s.processedCommandIds)) {
        errors.push(`${tag}.processedCommandIds must be an array`);
      }
      if (!isObject(s.engine)) {
        errors.push(`${tag}.engine must be an object`);
      }
      if (typeof s.checksum !== "string" || !snapshotChecksumValid(s)) {
        errors.push(`${tag}.checksum mismatch`);
      }
    }
  }

  // settings
  if (!isObject(input.settings)) {
    errors.push("settings must be an object");
  } else {
    const settings = input.settings as Record<string, unknown>;
    if (typeof settings.autoRun !== "boolean") {
      errors.push("settings.autoRun must be a boolean");
    }
    if (typeof settings.tickIntervalMs !== "number") {
      errors.push("settings.tickIntervalMs must be a number");
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return { ok: true, value: input as unknown as RunForgeFile, errors };
}

/**
 * Serialize a session into the portable RunForgeFile format.
 */
export function buildRunForgeFile(
  session: {
    definition: RunForgeFile["definition"];
    events: RunForgeFile["events"];
    snapshots: RunForgeFile["snapshots"];
    settings: RunForgeFile["settings"];
  },
): RunForgeFile {
  return {
    schemaVersion: "1.0",
    definition: session.definition,
    events: session.events,
    snapshots: session.snapshots,
    settings: session.settings,
  };
}

export function checksumOfSnapshot(snapshot: WorkflowSnapshot): string {
  const { checksum: _c, ...rest } = snapshot;
  void _c;
  return checksumOf(rest);
}

export { stableStringify };
