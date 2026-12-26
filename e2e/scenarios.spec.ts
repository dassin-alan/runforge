import { expect, test } from "@playwright/test";
import { join } from "node:path";
import {
  SCENARIO_IDS,
  currentTick,
  ensureEvidenceDirs,
  eventRowTexts,
  expectNoHorizontalOverflow,
  gotoApp,
  loadScenario,
  metric,
  metricValue,
  start,
  step,
  taskFailureReason,
  taskRow,
  workflowStatus,
} from "./helpers.js";

ensureEvidenceDirs();
const shots = join(process.cwd(), "EVIDENCE", "screenshots");

test.describe("RunForge Scenarios (real engine results)", () => {
  test("3. Happy DAG completes with every task succeeded", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    for (let i = 0; i < 12; i++) {
      if ((await workflowStatus(page)) === "succeeded") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("succeeded");
    for (const id of ["A", "B", "C", "D"]) {
      await expect(taskRow(page, id)).toHaveAttribute("data-status", "succeeded");
    }
    await expect(metricValue(page, "succeeded")).toHaveText("4");
    await expect(metricValue(page, "maxConcurrentObserved")).toHaveText("2");
    await page.screenshot({ path: join(shots, "happy-dag.png"), fullPage: true });
  });

  test("8. Retry Recovery: attempt 1 fails, waits 2 ticks, attempt 2 succeeds", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.retry);
    await start(page);
    for (let i = 0; i < 12; i++) {
      if ((await workflowStatus(page)) === "succeeded") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("succeeded");
    await expect(taskRow(page, "A")).toHaveAttribute("data-status", "succeeded");
    await expect(taskRow(page, "A")).toHaveAttribute("data-attempt", "2");
    const texts = await eventRowTexts(page);
    expect(texts.some((t) => t.includes("TASK_ATTEMPT_FAILED") && t.includes("A"))).toBe(true);
    expect(texts.some((t) => t.includes("TASK_RETRY_SCHEDULED") && t.includes("nextRetryTick:5"))).toBe(true);
    await page.screenshot({ path: join(shots, "retry-recovery.png"), fullPage: true });
  });

  test("9. Backoff Ladder produces retry delays 1, 2, 3 then final failure", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.backoff);
    await start(page);
    for (let i = 0; i < 16; i++) {
      if ((await workflowStatus(page)) === "failed") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("failed");
    await expect(taskRow(page, "A")).toHaveAttribute("data-status", "failed");
    await expect(metricValue(page, "retryCount")).toHaveText("3");
    const texts = await eventRowTexts(page);
    const backoffs = texts
      .filter((t) => t.includes("TASK_RETRY_SCHEDULED"))
      .map((t) => {
        const m = t.match(/backoffTicks:(\d+)/);
        return m ? Number(m[1]) : -1;
      });
    expect(backoffs).toEqual([1, 2, 3]);
    await page.screenshot({ path: join(shots, "backoff.png"), fullPage: true });
  });

  test("10. Lock Contention: gpu tasks never overlap, C runs in parallel", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.locks);
    await start(page);
    for (let i = 0; i < 10; i++) {
      if ((await workflowStatus(page)) === "succeeded") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("succeeded");
    await expect(metricValue(page, "activeLocks")).toHaveText("0");
    await expect(metricValue(page, "maxConcurrentObserved")).toHaveText("2");

    // A's lock must be released before B acquires it (no parallel gpu use)
    const aAcq = await lockSeq(page, "LOCK_ACQUIRED", "A");
    const aRel = await lockSeq(page, "LOCK_RELEASED", "A");
    const bAcq = await lockSeq(page, "LOCK_ACQUIRED", "B");
    expect(aAcq).toBeGreaterThan(0);
    expect(aRel).toBeGreaterThan(aAcq);
    expect(bAcq).toBeGreaterThanOrEqual(aRel);
    await page.screenshot({ path: join(shots, "lock-contention.png"), fullPage: true });
  });

  test("11. Timeout fires twice, releases locks, and the workflow fails", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.timeout);
    await start(page);
    for (let i = 0; i < 12; i++) {
      if ((await workflowStatus(page)) === "failed") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("failed");
    await expect(taskRow(page, "A")).toHaveAttribute("data-status", "failed");
    expect(await taskFailureReason(page, "A")).toBe("timeout");
    await expect(metricValue(page, "timeoutCount")).toHaveText("2");
    const texts = await eventRowTexts(page);
    const timeouts = texts.filter((t) => t.includes("TASK_TIMED_OUT"));
    expect(timeouts).toHaveLength(2);
    await page.screenshot({ path: join(shots, "timeout.png"), fullPage: true });
  });

  test("12. Continue Independent: broken branch blocks, healthy branch completes", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.independent);
    await start(page);
    for (let i = 0; i < 10; i++) {
      if ((await workflowStatus(page)) === "failed") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("failed");
    await expect(taskRow(page, "A")).toHaveAttribute("data-status", "failed");
    await expect(taskRow(page, "B")).toHaveAttribute("data-status", "blocked");
    await expect(taskRow(page, "C")).toHaveAttribute("data-status", "succeeded");
    await expect(taskRow(page, "D")).toHaveAttribute("data-status", "succeeded");
    await page.screenshot({ path: join(shots, "continue-independent.png"), fullPage: true });
  });

  test("13. Compensation runs undo-B before undo-A and reaches compensated", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.compensation);
    await start(page);
    for (let i = 0; i < 12; i++) {
      if ((await workflowStatus(page)) === "compensated") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("compensated");
    await expect(taskRow(page, "undo-A")).toHaveAttribute("data-status", "compensated");
    await expect(taskRow(page, "undo-B")).toHaveAttribute("data-status", "compensated");
    const bSeq = await compSeq(page, "undo-B");
    const aSeq = await compSeq(page, "undo-A");
    expect(bSeq).toBeGreaterThan(0);
    expect(aSeq).toBeGreaterThan(bSeq);
    await page.screenshot({ path: join(shots, "compensation.png"), fullPage: true });
  });

  test("15+16. Crash deletes the runtime, Restore rebuilds the exact pre-crash state", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.crash);
    await start(page);
    for (let i = 0; i < 40; i++) {
      if ((await workflowStatus(page)) === "succeeded") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("succeeded");
    expect(await currentTick(page)).toBe(22);
    expect(Number(await metric(page, "eventCount"))).toBeGreaterThanOrEqual(60);
    expect(Number(await metric(page, "snapshotCount"))).toBeGreaterThanOrEqual(2);

    const tickBefore = await currentTick(page);
    const eventsBefore = Number(await metric(page, "eventCount"));
    await page.getByTestId("btn-crash").click();
    await expect(page.getByTestId("crash-banner")).toBeVisible();
    await expect(page.getByTestId("status-display")).toHaveText("idle");

    await page.getByTestId("btn-restore").click();
    await expect(page.getByTestId("crash-banner")).not.toBeVisible();
    await expect(page.getByTestId("status-display")).toHaveText("succeeded");
    expect(await currentTick(page)).toBe(tickBefore);
    expect(Number(await metric(page, "eventCount"))).toBe(eventsBefore + 1);
    for (const id of ["A", "B", "C", "D", "E", "F", "G"]) {
      await expect(taskRow(page, id)).toHaveAttribute("data-status", "succeeded");
    }
    await page.screenshot({ path: join(shots, "crash-recovery.png"), fullPage: true });
  });

  test("17. corrupting the newest snapshot falls back to the older snapshot", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.crash);
    await start(page);
    for (let i = 0; i < 40; i++) {
      if ((await workflowStatus(page)) === "succeeded") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("succeeded");
    expect(Number(await metric(page, "snapshotCount"))).toBeGreaterThanOrEqual(2);

    await page.getByTestId("btn-corrupt-snapshot").click();
    await expect(page.getByTestId("command-result")).toContainText("corrupted");
    await page.getByTestId("btn-crash").click();
    await expect(page.getByTestId("crash-banner")).toBeVisible();
    await page.getByTestId("btn-restore").click();
    await expect(page.getByTestId("status-display")).toHaveText("succeeded");
    // recovery fell back to the older valid snapshot (event 25), not the newest (50)
    const texts = await eventRowTexts(page);
    const recovery = texts.find((t) => t.includes("RECOVERY_COMPLETED")) ?? "";
    expect(recovery).toContain("source:snapshot");
    expect(recovery).toContain("snapshotEventSequence:25");
    for (const id of ["A", "B", "C", "D", "E", "F", "G"]) {
      await expect(taskRow(page, id)).toHaveAttribute("data-status", "succeeded");
    }
  });

  test("21. 1366x768 layout has no horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 1366, height: 768 });
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.retry);
    await start(page);
    await step(page, 4);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: join(shots, "dashboard-1366x768.png"), fullPage: true });
  });

  test("22. 1920x1080 layout has no horizontal overflow", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    await step(page, 4);
    await expectNoHorizontalOverflow(page);
    await page.screenshot({ path: join(shots, "dashboard-1920x1080.png"), fullPage: true });
  });

  test("25. full console screenshot at 1920x1080", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1080 });
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.locks);
    await start(page);
    await step(page, 2);
    await page.screenshot({ path: join(shots, "console-1920.png"), fullPage: true });
  });
});

async function lockSeq(page: import("@playwright/test").Page, type: string, taskId: string): Promise<number> {
  const rows = page.locator(`[data-testid="event-row"][data-type="${type}"][data-task="${taskId}"]`);
  const count = await rows.count();
  if (count === 0) return 0;
  const seq = await rows.first().getAttribute("data-sequence");
  return seq ? Number(seq) : 0;
}

async function compSeq(page: import("@playwright/test").Page, taskId: string): Promise<number> {
  const rows = page.locator(`[data-testid="event-row"][data-type="COMPENSATION_SUCCEEDED"][data-task="${taskId}"]`);
  const count = await rows.count();
  if (count === 0) return 0;
  const seq = await rows.first().getAttribute("data-sequence");
  return seq ? Number(seq) : 0;
}
