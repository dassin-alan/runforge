import type {
  EngineState,
  WorkflowEvent,
  WorkflowSession,
  WorkflowSnapshot,
} from "../domain/workflow.js";
import { appendWorkflowEvent } from "../domain/events.js";

/**
 * Deterministic canonical JSON: object keys are sorted recursively so that
 * checksums are stable across platforms and engine versions.
 */
export function stableStringify(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(",")}]`;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const keys = Object.keys(obj).sort();
    const parts = keys.map(
      (k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`,
    );
    return `{${parts.join(",")}}`;
  }
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") {
    if (Number.isNaN(value)) return "NaN";
    if (value === Infinity) return "Infinity";
    if (value === -Infinity) return "-Infinity";
    return String(value);
  }
  if (typeof value === "boolean") return value ? "true" : "false";
  if (value === undefined) return "undefined";
  return String(value);
}

/**
 * FNV-1a 64-bit hash over the UTF-8 bytes of the canonical string. Produces a
 * 16-character hex digest. Deterministic everywhere; not a cryptographic hash.
 */
export function checksumOf(value: unknown): string {
  const str = stableStringify(value);
  let hash = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  const bytes = new TextEncoder().encode(str);
  for (const byte of bytes) {
    hash ^= BigInt(byte);
    hash = (hash * prime) & mask;
  }
  return hash.toString(16).padStart(16, "0");
}

function snapshotBase(
  session: WorkflowSession,
): Omit<WorkflowSnapshot, "checksum"> {
  return {
    workflowId: session.engine.runtime.workflowId,
    eventSequence: session.engine.runtime.eventSequence,
    runtime: structuredClone(session.engine.runtime),
    processedCommandIds: [...session.engine.processedCommandIds],
    engine: structuredClone(session.engine),
  };
}

/**
 * Create a snapshot of the complete recoverable state. The checksum covers the
 * full runtime, the engine state, the processed command ids and the event
 * sequence — any change to any of those breaks the checksum.
 */
export function createWorkflowSnapshot(session: WorkflowSession): WorkflowSnapshot {
  const base = snapshotBase(session);
  const checksum = checksumOf(base);
  const snapshot: WorkflowSnapshot = { ...base, checksum };
  session.snapshots.push(snapshot);
  session.engine.runtime.snapshotCount = session.snapshots.length;
  appendWorkflowEvent(
    session.engine.runtime,
    session.events,
    "SNAPSHOT_CREATED",
    null,
    { eventSequence: snapshot.eventSequence },
  );
  return snapshot;
}

export function isValidSnapshot(snapshot: WorkflowSnapshot): boolean {
  try {
    const { checksum, ...rest } = snapshot;
    return checksumOf(rest) === checksum;
  } catch {
    return false;
  }
}

export function sortSnapshots(snapshots: WorkflowSnapshot[]): WorkflowSnapshot[] {
  return [...snapshots].sort((a, b) => a.eventSequence - b.eventSequence);
}

export type { WorkflowEvent };
export type { EngineState };
