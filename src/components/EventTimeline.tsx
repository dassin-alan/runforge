import type { WorkflowSession } from "../domain/workflow.js";

export function payloadSummary(payload: unknown): string {
  if (payload === null || payload === undefined) return "";
  if (typeof payload !== "object") return String(payload);
  const obj = payload as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of ["attempt", "nextRetryTick", "backoffTicks", "progressTicks", "startedTick", "failureReason", "reason", "locks", "timeoutTicks", "source", "snapshotEventSequence", "commandId", "eventSequence"]) {
    const v = obj[key];
    if (v === undefined) continue;
    if (key === "locks" && Array.isArray(v)) {
      parts.push(`locks:[${(v as string[]).join(",")}]`);
    } else if (key === "commandId") {
      continue;
    } else {
      parts.push(`${key}:${String(v)}`);
    }
  }
  return parts.join(" ");
}

export interface EventTimelineProps {
  session: WorkflowSession;
  taskFilter: string;
  typeFilter: string;
  onTaskFilter: (value: string) => void;
  onTypeFilter: (value: string) => void;
}

export function EventTimeline(props: EventTimelineProps) {
  const { session, taskFilter, typeFilter, onTaskFilter, onTypeFilter } = props;
  const taskIds = session.definition.tasks.map((t) => t.id).sort();
  const types = new Set<string>();
  for (const e of session.events) types.add(e.type);
  const typeList = [...types].sort();

  const filtered = session.events.filter((e) => {
    if (taskFilter && e.taskId !== taskFilter) return false;
    if (typeFilter && e.type !== typeFilter) return false;
    return true;
  });

  return (
    <div className="timeline">
      <div className="timeline-filters">
        <label>
          Task
          <select
            data-testid="filter-task"
            value={taskFilter}
            onChange={(ev) => onTaskFilter(ev.target.value)}
            aria-label="Filter events by task"
          >
            <option value="">All tasks</option>
            {taskIds.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
        <label>
          Event type
          <select
            data-testid="filter-type"
            value={typeFilter}
            onChange={(ev) => onTypeFilter(ev.target.value)}
            aria-label="Filter events by type"
          >
            <option value="">All types</option>
            {typeList.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
        <span className="muted" data-testid="event-count">
          {filtered.length} / {session.events.length} events
        </span>
      </div>
      <div className="timeline-list" data-testid="event-timeline">
        {filtered.map((e) => (
          <div
            key={e.eventId}
            className="event-row"
            data-testid="event-row"
            data-sequence={e.sequence}
            data-type={e.type}
            data-tick={e.tick}
            data-task={e.taskId ?? ""}
          >
            <span className="mono seq">#{e.sequence}</span>
            <span className="mono tick">t{e.tick}</span>
            <span className={`event-type type-${e.type.toLowerCase()}`}>{e.type}</span>
            <span className="mono task">{e.taskId ?? "—"}</span>
            <span className="event-payload mono">{payloadSummary(e.payload)}</span>
          </div>
        ))}
        {filtered.length === 0 && (
          <p className="muted">No events match the current filters.</p>
        )}
      </div>
    </div>
  );
}
