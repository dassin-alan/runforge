import { useEffect, useMemo, useRef, useState } from "react";
import {
  SCENARIOS,
  advanceWorkflowTick,
  cancelWorkflow,
  cloneSession,
  createWorkflowSession,
  exportRunForgeFile,
  importRunForgeFile,
  pauseWorkflow,
  resetWorkflow,
  restoreWorkflow,
  resumeWorkflow,
  selectWorkflowMetrics,
  simulateCrash,
  startWorkflow,
} from "./index.js";
import type { CommandResult, WorkflowSession } from "./index.js";
import { DagView } from "./components/DagView.js";
import { TaskPanel } from "./components/TaskPanel.js";
import { MetricsPanel } from "./components/MetricsPanel.js";
import { EventTimeline } from "./components/EventTimeline.js";
import { LocksPanel } from "./components/LocksPanel.js";

let uid = 0;
function commandId(): string {
  uid += 1;
  return `ui-${uid}`;
}

function initialSession(): WorkflowSession {
  const def = SCENARIOS[0]!.definition;
  return createWorkflowSession(structuredClone(def));
}

export function App() {
  const [session, setSession] = useState<WorkflowSession>(initialSession);
  const [scenarioId, setScenarioId] = useState<string>(SCENARIOS[0]!.id);
  const [message, setMessage] = useState<CommandResult | null>(null);
  const [autoRun, setAutoRun] = useState(false);
  const [taskFilter, setTaskFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const autoRunRef = useRef(autoRun);
  autoRunRef.current = autoRun;

  const metrics = useMemo(() => selectWorkflowMetrics(session), [session]);

  function mutate(fn: (s: WorkflowSession) => CommandResult) {
    setSession((s) => {
      const next = cloneSession(s);
      const r = fn(next);
      setMessage(r);
      return next;
    });
  }

  // Auto-run: drive ticks from the UI (never from the engine itself).
  useEffect(() => {
    if (!autoRunRef.current) return;
    const timer = window.setInterval(() => {
      if (autoRunRef.current) {
        setSession((s) => {
          if (
            s.engine.runtime.status !== "running" &&
            s.engine.runtime.status !== "compensating"
          ) {
            return s;
          }
          const next = cloneSession(s);
          const r = advanceWorkflowTick(next, commandId());
          setMessage(r);
          return next;
        });
      }
    }, 250);
    return () => window.clearInterval(timer);
  }, [autoRun]);

  function loadScenario(id: string) {
    const sc = SCENARIOS.find((s) => s.id === id);
    if (!sc) return;
    setScenarioId(id);
    setSession(createWorkflowSession(structuredClone(sc.definition)));
    setMessage({ ok: true, applied: true, payload: { scenario: sc.name } });
  }

  function onExport() {
    const file = exportRunForgeFile(session);
    const blob = new Blob([JSON.stringify(file, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `runforge-${session.definition.id}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setMessage({ ok: true, applied: true, payload: { exported: true } });
  }

  function onImportFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result));
        mutate((s) => importRunForgeFile(s, parsed, commandId()));
      } catch (err) {
        setMessage({
          ok: false,
          applied: false,
          error: `import parse failed: ${String(err)}`,
        });
      }
    };
    reader.readAsText(file);
  }

  const statuses = useMemo(() => {
    const out: Record<string, string> = {};
    for (const [id, tr] of Object.entries(session.engine.runtime.tasks)) {
      out[id] = tr.status;
    }
    return out;
  }, [session]);

  const attempts = useMemo(() => {
    const out: Record<string, number> = {};
    for (const [id, tr] of Object.entries(session.engine.runtime.tasks)) {
      out[id] = tr.attempt;
    }
    return out;
  }, [session]);

  const retryTicks = useMemo(() => {
    const out: Record<string, number | null> = {};
    for (const [id, tr] of Object.entries(session.engine.runtime.tasks)) {
      out[id] = tr.nextRetryTick;
    }
    return out;
  }, [session]);

  const failureReasons = useMemo(() => {
    const out: Record<string, string | null> = {};
    for (const [id, tr] of Object.entries(session.engine.runtime.tasks)) {
      out[id] = tr.failureReason;
    }
    return out;
  }, [session]);

  const compTasks = useMemo(
    () => new Set(session.definition.tasks.filter((t) => t.compensationTaskId).map((t) => t.compensationTaskId!)),
    [session],
  );

  const canStep =
    (session.engine.runtime.status === "running" ||
      session.engine.runtime.status === "compensating") &&
    !session.crashed;

  return (
    <div className="app">
      <header className="topbar">
        <h1 className="brand">RunForge</h1>
        <div className="topbar-meta">
          <span className="mono" data-testid="workflow-name">
            {session.definition.name}
          </span>
          <span className="mono" data-testid="tick-display">
            Tick {metrics.tick}
          </span>
          <span
            className={`status-pill status-wf-${metrics.workflowStatus}`}
            data-testid="status-display"
          >
            {metrics.workflowStatus}
          </span>
          {session.crashed && (
            <span className="crash-banner" data-testid="crash-banner">
              CRASHED — runtime deleted, events & snapshots retained
            </span>
          )}
        </div>
      </header>

      <section className="controls" aria-label="Workflow controls">
        <label>
          Scenario
          <select
            data-testid="scenario-select"
            value={scenarioId}
            onChange={(ev) => setScenarioId(ev.target.value)}
          >
            {SCENARIOS.map((sc) => (
              <option key={sc.id} value={sc.id}>
                {sc.name}
              </option>
            ))}
          </select>
        </label>
        <button
          data-testid="btn-load-scenario"
          onClick={() => loadScenario(scenarioId)}
        >
          Load Scenario
        </button>
        <button data-testid="btn-start" onClick={() => mutate((s) => startWorkflow(s, commandId()))}>
          Start
        </button>
        <button data-testid="btn-pause" onClick={() => mutate((s) => pauseWorkflow(s, commandId()))}>
          Pause
        </button>
        <button data-testid="btn-resume" onClick={() => mutate((s) => resumeWorkflow(s, commandId()))}>
          Resume
        </button>
        <button data-testid="btn-step" disabled={!canStep} onClick={() => mutate((s) => advanceWorkflowTick(s, commandId()))}>
          Step Tick
        </button>
        <button data-testid="btn-cancel" onClick={() => mutate((s) => cancelWorkflow(s, commandId()))}>
          Cancel
        </button>
        <button data-testid="btn-crash" onClick={() => mutate((s) => { simulateCrash(s); return { ok: true, applied: true, payload: { crashed: true } }; })}>
          Crash
        </button>
        <button data-testid="btn-restore" onClick={() => mutate((s) => restoreWorkflow(s, commandId()))}>
          Restore
        </button>
        <button
          data-testid="btn-corrupt-snapshot"
          title="Testing utility: flip the newest snapshot checksum to simulate corruption"
          onClick={() =>
            mutate((s) => {
              const snaps = [...s.snapshots].sort(
                (a, b) => a.eventSequence - b.eventSequence,
              );
              const newest = snaps[snaps.length - 1];
              if (!newest) {
                return {
                  ok: false,
                  applied: false,
                  error: "no snapshot to corrupt",
                };
              }
              const idx = s.snapshots.indexOf(newest);
              s.snapshots[idx] = { ...newest, checksum: "0".repeat(16) };
              return { ok: true, applied: true, payload: { corrupted: newest.eventSequence } };
            })
          }
        >
          Corrupt Snapshot
        </button>
        <button data-testid="btn-export" onClick={onExport}>
          Export
        </button>
        <button data-testid="btn-import" onClick={() => fileInputRef.current?.click()}>
          Import
        </button>
        <input
          ref={fileInputRef}
          type="file"
          accept="application/json"
          style={{ display: "none" }}
          data-testid="import-file"
          onChange={(ev) => {
            const f = ev.target.files?.[0];
            if (f) onImportFile(f);
            ev.target.value = "";
          }}
        />
        <button
          data-testid="btn-reset"
          onClick={() => {
            setSession(resetWorkflow(session));
            setMessage({ ok: true, applied: true, payload: { reset: true } });
          }}
        >
          Reset
        </button>
        <label className="inline">
          <input
            type="checkbox"
            data-testid="auto-run"
            checked={autoRun}
            onChange={(ev) => setAutoRun(ev.target.checked)}
          />
          Auto-run
        </label>
      </section>

      <div className="result-line" data-testid="command-result" aria-live="polite">
        {message ? (
          message.ok ? (
            <span className="ok">
              ok{message.applied ? "" : " (cached)"}
              {message.payload ? ` — ${JSON.stringify(message.payload)}` : ""}
            </span>
          ) : (
            <span className="err">error — {message.error}</span>
          )
        ) : (
          <span className="muted">Select a scenario and press Start.</span>
        )}
      </div>

      <main className="layout">
        <aside className="panel" aria-label="Workflow definition">
          <h2>Workflow</h2>
          <div className="definition-info">
            <div>
              <span className="muted">maxConcurrency</span>{" "}
              <span className="mono" data-testid="max-concurrency">
                {session.definition.maxConcurrency}
              </span>
            </div>
            <div>
              <span className="muted">failurePolicy</span>{" "}
              <span className="mono" data-testid="failure-policy">
                {session.definition.failurePolicy}
              </span>
            </div>
            <div>
              <span className="muted">tasks</span>{" "}
              <span className="mono">{session.definition.tasks.length}</span>
            </div>
            <div>
              <span className="muted">compensation tasks</span>{" "}
              <span className="mono">{compTasks.size}</span>
            </div>
          </div>
          <h2>Metrics</h2>
          <MetricsPanel session={session} />
          <h2>Locks</h2>
          <LocksPanel session={session} />
        </aside>

        <section className="main-col">
          <div className="panel">
            <h2>DAG</h2>
            <DagView
              definition={session.definition}
              statuses={statuses}
              attempts={attempts}
              retryTicks={retryTicks}
              failureReasons={failureReasons}
            />
          </div>
          <div className="panel">
            <h2>Tasks</h2>
            <TaskPanel
              tasks={session.definition.tasks}
              runtimes={session.engine.runtime.tasks}
              depth={session.engine.dependencyDepth}
              compTasks={compTasks}
            />
          </div>
        </section>

        <aside className="panel" aria-label="Event timeline">
          <h2>Event Timeline</h2>
          <EventTimeline
            session={session}
            taskFilter={taskFilter}
            typeFilter={typeFilter}
            onTaskFilter={setTaskFilter}
            onTypeFilter={setTypeFilter}
          />
        </aside>
      </main>
    </div>
  );
}
