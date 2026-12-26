import type {
  TaskDefinition,
  WorkflowDefinition,
} from "../domain/workflow.js";
import { naturalCompare } from "../engine/graph.js";
import { computeDependencyDepth } from "../engine/graph.js";

interface DagNodeLayout {
  task: TaskDefinition;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  row: number;
}

interface EdgeLayout {
  from: { x: number; y: number };
  to: { x: number; y: number };
  taskId: string;
  depId: string;
}

export function layoutDag(
  definition: WorkflowDefinition,
  _statuses: Record<string, string>,
): { nodes: DagNodeLayout[]; edges: EdgeLayout[]; width: number; height: number } {
  const depth = computeDependencyDepth(definition);
  const byDepth = new Map<number, TaskDefinition[]>();
  for (const t of definition.tasks) {
    const d = depth[t.id] ?? 0;
    if (!byDepth.has(d)) byDepth.set(d, []);
    byDepth.get(d)!.push(t);
  }
  const orderedDepths = [...byDepth.keys()].sort((a, b) => a - b);
  const maxPerLayer = Math.max(1, ...orderedDepths.map((d) => byDepth.get(d)!.length));

  const NODE_W = 150;
  const NODE_H = 58;
  const COL_GAP = 190;
  const ROW_GAP = 78;

  const nodes: DagNodeLayout[] = [];
  orderedDepths.forEach((d, colIndex) => {
    const tasks = [...byDepth.get(d)!].sort((a, b) => naturalCompare(a.id, b.id));
    const layerHeight = maxPerLayer * ROW_GAP;
    tasks.forEach((task, rowIndex) => {
      const total = tasks.length;
      const startY = (layerHeight - total * ROW_GAP) / 2 + 16;
      nodes.push({
        task,
        x: 24 + colIndex * COL_GAP,
        y: startY + rowIndex * ROW_GAP,
        w: NODE_W,
        h: NODE_H,
        depth: d,
        row: rowIndex,
      });
    });
  });

  const byId = new Map(nodes.map((n) => [n.task.id, n]));
  const edges: EdgeLayout[] = [];
  for (const n of nodes) {
    for (const dep of n.task.dependsOn) {
      const depNode = byId.get(dep);
      if (!depNode) continue;
      edges.push({
        from: { x: depNode.x + depNode.w, y: depNode.y + depNode.h / 2 },
        to: { x: n.x, y: n.y + n.h / 2 },
        taskId: n.task.id,
        depId: dep,
      });
    }
  }

  const width = 24 + orderedDepths.length * COL_GAP + 40;
  const height = Math.max(200, maxPerLayer * ROW_GAP + 60);
  return { nodes, edges, width, height };
}

export interface DagViewProps {
  definition: WorkflowDefinition;
  statuses: Record<string, string>;
  attempts: Record<string, number>;
  retryTicks: Record<string, number | null>;
  failureReasons: Record<string, string | null>;
}

export function DagView(props: DagViewProps) {
  const { definition, statuses, attempts, retryTicks, failureReasons } = props;
  const { nodes, edges, width, height } = layoutDag(definition, statuses);

  return (
    <div className="dag-container" data-testid="dag-view">
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label="Workflow dependency graph"
      >
        <defs>
          <marker
            id="arrow"
            markerWidth="8"
            markerHeight="8"
            refX="7"
            refY="3"
            orient="auto"
            markerUnits="strokeWidth"
          >
            <path d="M0,0 L0,6 L8,3 z" fill="#8b949e" />
          </marker>
        </defs>
        {edges.map((e, i) => (
          <line
            key={`${e.taskId}-${e.depId}-${i}`}
            x1={e.from.x}
            y1={e.from.y}
            x2={e.to.x}
            y2={e.to.y}
            stroke="#8b949e"
            strokeWidth="1.5"
            markerEnd="url(#arrow)"
          />
        ))}
        {nodes.map((n) => {
          const status = statuses[n.task.id] ?? "pending";
          const attempt = attempts[n.task.id] ?? 0;
          const retry = retryTicks[n.task.id];
          const reason = failureReasons[n.task.id];
          return (
            <g
              key={n.task.id}
              data-testid={`dag-node-${n.task.id}`}
              data-status={status}
              data-attempt={String(attempt)}
              transform={`translate(${n.x},${n.y})`}
            >
              <rect
                width={n.w}
                height={n.h}
                rx="6"
                className={`dag-node dag-node-${status}`}
              />
              <text x="8" y="20" className="dag-title">
                {n.task.id}
              </text>
              <text x="8" y="38" className="dag-name">
                {n.task.name}
              </text>
              <text x="8" y="52" className="dag-status">
                {status}
                {retry !== null && retry !== undefined
                  ? ` · retry@${retry}`
                  : ""}
                {attempt > 1 ? ` · attempt ${attempt}` : ""}
                {reason ? ` · ${reason}` : ""}
              </text>
            </g>
          );
        })}
      </svg>
      {nodes.length === 0 && (
        <p className="muted">No tasks defined in this workflow.</p>
      )}
    </div>
  );
}
