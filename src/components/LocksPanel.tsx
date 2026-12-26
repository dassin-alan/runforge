import type { WorkflowSession } from "../domain/workflow.js";

export function LocksPanel(props: { session: WorkflowSession }) {
  const { activeLocks } = props.session.engine.runtime;
  const entries = Object.entries(activeLocks).sort((a, b) => a[0].localeCompare(b[0]));
  return (
    <div data-testid="locks-panel">
      {entries.length === 0 && <p className="muted">No resource locks are currently held.</p>}
      {entries.map(([lock, holder]) => (
        <div
          key={lock}
          className="lock-row"
          data-testid={`lock-${lock}`}
          data-holder={holder}
        >
          <span className="mono lock-name">{lock}</span>
          <span className="mono lock-holder">→ {holder}</span>
        </div>
      ))}
    </div>
  );
}
