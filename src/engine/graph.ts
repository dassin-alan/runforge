import type { TaskDefinition, WorkflowDefinition } from "../domain/workflow.js";

/**
 * Deterministic natural comparison: `task-2` sorts before `task-10`.
 */
export function naturalCompare(a: string, b: string): number {
  const segA = a.match(/\d+|\D+/g) ?? [a];
  const segB = b.match(/\d+|\D+/g) ?? [b];
  const len = Math.max(segA.length, segB.length);
  for (let i = 0; i < len; i++) {
    const sa = segA[i];
    const sb = segB[i];
    if (sa === undefined) return -1;
    if (sb === undefined) return 1;
    const na = /^\d+$/.test(sa);
    const nb = /^\d+$/.test(sb);
    if (na && nb) {
      const d = BigInt(sa) - BigInt(sb);
      if (d !== 0n) return d < 0n ? -1 : 1;
    } else {
      const d = sa < sb ? -1 : sa > sb ? 1 : 0;
      if (d !== 0) return d;
    }
  }
  return 0;
}

export interface GraphValidationResult {
  ok: boolean;
  errors: string[];
  cyclePath: string[] | null;
}

/**
 * Detect a cycle and return the full cycle path (e.g. ["A","B","C","A"]).
 * Uses DFS with a color marker and an explicit stack.
 */
function findCycle(
  tasks: TaskDefinition[],
): { cycle: string[] } | null {
  const adj = new Map<string, string[]>();
  const byId = new Map<string, TaskDefinition>();
  for (const t of tasks) {
    if (t === null || typeof t !== "object" || typeof t.id !== "string") continue;
    adj.set(t.id, Array.isArray(t.dependsOn) ? [...t.dependsOn] : []);
    byId.set(t.id, t);
  }
  const WHITE = 0;
  const GRAY = 1;
  const BLACK = 2;
  const color = new Map<string, number>();
  for (const t of tasks) color.set(t.id, WHITE);
  const stack: string[] = [];

  for (const t of tasks) {
    if (color.get(t.id) !== WHITE) continue;
    const result = dfs(t.id);
    if (result) return result;
  }
  return null;

  function dfs(node: string): { cycle: string[] } | null {
    color.set(node, GRAY);
    stack.push(node);
    for (const dep of adj.get(node) ?? []) {
      const c = color.get(dep) ?? WHITE;
      if (c === GRAY) {
        const start = stack.indexOf(dep);
        const cycle = [...stack.slice(start), dep];
        return { cycle };
      }
      if (c === WHITE) {
        const r = dfs(dep);
        if (r) return r;
      }
    }
    stack.pop();
    color.set(node, BLACK);
    return null;
  }
}

export function validateWorkflowGraph(
  workflow: WorkflowDefinition,
): GraphValidationResult {
  const errors: string[] = [];
  const byId = new Map<string, TaskDefinition>();
  const seen = new Set<string>();

  if (workflow.maxConcurrency < 1 || workflow.maxConcurrency > 8) {
    errors.push(
      `maxConcurrency must be between 1 and 8 (got ${workflow.maxConcurrency})`,
    );
  }
  const validPolicies = ["stop", "continue-independent", "compensate"];
  if (!validPolicies.includes(workflow.failurePolicy)) {
    errors.push(`unknown failurePolicy "${String(workflow.failurePolicy)}"`);
  }

  for (const t of workflow.tasks) {
    if (t === null || typeof t !== "object") {
      errors.push("task must be an object");
      continue;
    }
    if (typeof t.id !== "string" || t.id.length === 0) {
      errors.push("task id must be a non-empty string");
      continue;
    }
    if (seen.has(t.id)) {
      errors.push(`duplicate task id "${t.id}"`);
    }
    seen.add(t.id);
    byId.set(t.id, t);
  }

  const compReferenced = new Set<string>();
  for (const t of workflow.tasks) {
    if (t && typeof t === "object" && typeof t.id === "string" && t.id !== "" && t.compensationTaskId) {
      compReferenced.add(t.compensationTaskId);
    }
  }

  for (const t of workflow.tasks) {
    if (t === null || typeof t !== "object" || typeof t.id !== "string" || t.id === "") {
      continue;
    }
    if (!Array.isArray(t.dependsOn)) {
      errors.push(`task "${t.id}" dependsOn must be an array`);
      continue;
    }
    for (const dep of t.dependsOn) {
      if (dep === t.id) {
        errors.push(`task "${t.id}" depends on itself`);
      } else if (!byId.has(dep)) {
        errors.push(
          `task "${t.id}" depends on missing task "${dep}"`,
        );
      }
    }
    if (!(t.durationTicks >= 1 && t.durationTicks <= 20)) {
      errors.push(
        `task "${t.id}" durationTicks must be an integer in [1,20] (got ${t.durationTicks})`,
      );
    }
    const rp = t.retryPolicy;
    if (rp === null || typeof rp !== "object") {
      errors.push(`task "${t.id}" retryPolicy must be an object`);
    } else {
      if (!(rp.maxAttempts >= 1 && rp.maxAttempts <= 5)) {
        errors.push(
          `task "${t.id}" retryPolicy.maxAttempts must be in [1,5] (got ${rp.maxAttempts})`,
        );
      }
      if (!(rp.initialBackoffTicks >= 0)) {
        errors.push(
          `task "${t.id}" retryPolicy.initialBackoffTicks must be >= 0 (got ${rp.initialBackoffTicks})`,
        );
      }
      if (!(rp.multiplier >= 1)) {
        errors.push(
          `task "${t.id}" retryPolicy.multiplier must be >= 1 (got ${rp.multiplier})`,
        );
      }
      if (!(rp.maxBackoffTicks >= rp.initialBackoffTicks)) {
        errors.push(
          `task "${t.id}" retryPolicy.maxBackoffTicks must be >= initialBackoffTicks`,
        );
      }
    }
    if (t.timeoutTicks !== null && !(t.timeoutTicks >= 1)) {
      errors.push(
        `task "${t.id}" timeoutTicks must be null or a positive integer`,
      );
    }
    if (!Array.isArray(t.resourceLocks)) {
      errors.push(`task "${t.id}" resourceLocks must be an array`);
    } else {
      const lockSet = new Set<string>();
      for (const lock of t.resourceLocks) {
        if (typeof lock !== "string") {
          errors.push(`task "${t.id}" resourceLocks entries must be strings`);
          continue;
        }
        if (lockSet.has(lock)) {
          errors.push(`task "${t.id}" has duplicate resource lock "${lock}"`);
        }
        lockSet.add(lock);
      }
    }
    if (t.compensationTaskId !== null) {
      if (!byId.has(t.compensationTaskId)) {
        errors.push(
          `task "${t.id}" references missing compensation task "${t.compensationTaskId}"`,
        );
      }
      const compTask = byId.get(t.compensationTaskId);
      if (compTask && compTask.compensationTaskId !== null) {
        errors.push(
          `compensation task "${t.compensationTaskId}" must not itself define a compensationTaskId`,
        );
      }
      if (compTask && compReferenced.has(t.id)) {
        errors.push(
          `task "${t.id}" is used both as a normal task and as a compensation target of "${t.compensationTaskId}"`,
        );
      }
    }
  }

  const cycle = findCycle(workflow.tasks);
  let cyclePath: string[] | null = null;
  if (cycle) {
    cyclePath = cycle.cycle;
    errors.push(`workflow contains a cycle: ${cycle.cycle.join(" → ")}`);
  }

  return { ok: errors.length === 0, errors, cyclePath };
}

/**
 * Deterministic topological sort. Kahn's algorithm with a priority queue
 * ordered by natural task-id comparison. Returns null when a cycle exists.
 */
export function topologicalSort(
  workflow: WorkflowDefinition,
): string[] | null {
  const byId = new Map<string, TaskDefinition>();
  for (const t of workflow.tasks) byId.set(t.id, t);
  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const t of workflow.tasks) {
    inDegree.set(t.id, t.dependsOn.length);
    for (const dep of t.dependsOn) {
      if (!dependents.has(dep)) dependents.set(dep, []);
      dependents.get(dep)!.push(t.id);
    }
  }
  const queue: string[] = workflow.tasks
    .filter((t) => inDegree.get(t.id) === 0)
    .map((t) => t.id)
    .sort(naturalCompare);

  const order: string[] = [];
  while (queue.length > 0) {
    const node = queue.shift()!;
    order.push(node);
    for (const dep of dependents.get(node) ?? []) {
      const d = inDegree.get(dep)! - 1;
      inDegree.set(dep, d);
      if (d === 0) {
        // insert maintaining sorted order
        let lo = 0;
        let hi = queue.length;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (naturalCompare(queue[mid]!, dep) <= 0) lo = mid + 1;
          else hi = mid;
        }
        queue.splice(lo, 0, dep);
      }
    }
  }
  if (order.length !== workflow.tasks.length) return null;
  return order;
}

/**
 * Longest dependency depth for each task (sources have depth 0). Used as a
 * deterministic scheduling priority tie-breaker.
 */
export function computeDependencyDepth(
  workflow: WorkflowDefinition,
): Record<string, number> {
  const byId = new Map<string, TaskDefinition>();
  for (const t of workflow.tasks) byId.set(t.id, t);
  const memo = new Map<string, number>();
  const depthOf = (id: string): number => {
    const cached = memo.get(id);
    if (cached !== undefined) return cached;
    const t = byId.get(id);
    if (!t) return 0;
    if (t.dependsOn.length === 0) {
      memo.set(id, 0);
      return 0;
    }
    let max = 0;
    for (const dep of t.dependsOn) {
      max = Math.max(max, depthOf(dep) + 1);
    }
    memo.set(id, max);
    return max;
  };
  const result: Record<string, number> = {};
  for (const t of workflow.tasks) result[t.id] = depthOf(t.id);
  return result;
}

/**
 * Transitive descendants of a task in the dependency graph.
 */
export function computeDescendants(
  workflow: WorkflowDefinition,
  taskId: string,
): Set<string> {
  const byId = new Map<string, TaskDefinition>();
  for (const t of workflow.tasks) byId.set(t.id, t);
  const result = new Set<string>();
  const visit = (id: string) => {
    for (const t of workflow.tasks) {
      if (t.dependsOn.includes(id)) {
        if (!result.has(t.id)) {
          result.add(t.id);
          visit(t.id);
        }
      }
    }
  };
  visit(taskId);
  return result;
}
