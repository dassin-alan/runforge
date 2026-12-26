import type {
  TaskDefinition,
  TaskRuntime,
} from "../domain/workflow.js";

export interface TaskPanelProps {
  tasks: TaskDefinition[];
  runtimes: Record<string, TaskRuntime>;
  depth: Record<string, number>;
  compTasks: Set<string>;
}

export function TaskPanel(props: TaskPanelProps) {
  const { tasks, runtimes, depth, compTasks } = props;
  const ordered = [...tasks].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
  return (
    <div className="panel-scroll" data-testid="task-panel">
      <table className="task-table">
        <thead>
          <tr>
            <th>ID</th>
            <th>Name</th>
            <th>Status</th>
            <th>Att</th>
            <th>Prog</th>
            <th>Retry@</th>
            <th>Locks</th>
            <th>Depends</th>
            <th>Failure</th>
          </tr>
        </thead>
        <tbody>
          {ordered.map((t) => {
            const tr = runtimes[t.id];
            const status = tr?.status ?? "pending";
            return (
              <tr
                key={t.id}
                data-testid={`task-row-${t.id}`}
                data-status={status}
                data-attempt={String(tr?.attempt ?? 0)}
                data-progress={`${tr?.progressTicks ?? 0}/${t.durationTicks}`}
                data-locks={t.resourceLocks.join(",")}
                data-depends={t.dependsOn.join(",")}
                data-nextretry={tr?.nextRetryTick ?? ""}
                data-failurereason={tr?.failureReason ?? ""}
                data-depth={String(depth[t.id] ?? 0)}
                data-comp={compTasks.has(t.id) ? "true" : "false"}
              >
                <td className="mono">{t.id}</td>
                <td>{t.name}</td>
                <td>
                  <span className={`status-pill status-${status}`}>{status}</span>
                </td>
                <td className="mono">{tr?.attempt ?? 0}</td>
                <td className="mono">
                  {tr?.progressTicks ?? 0}/{t.durationTicks}
                </td>
                <td className="mono">{tr?.nextRetryTick ?? "—"}</td>
                <td className="mono">
                  {t.resourceLocks.length > 0 ? t.resourceLocks.join(", ") : "—"}
                </td>
                <td className="mono">
                  {t.dependsOn.length > 0 ? t.dependsOn.join(", ") : "—"}
                </td>
                <td className="mono fail-reason">{tr?.failureReason ?? "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
