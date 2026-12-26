import { expect, test } from "@playwright/test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  SCENARIO_IDS,
  currentTick,
  ensureEvidenceDirs,
  eventRowCount,
  gotoApp,
  loadScenario,
  metric,
  metricValue,
  start,
  step,
  taskRow,
  workflowStatus,
} from "./helpers.js";

ensureEvidenceDirs();

test.describe("RunForge Console", () => {
  test("1. page boots to a clean idle dashboard", async ({ page }) => {
    await gotoApp(page);
    await expect(page.getByTestId("status-display")).toHaveText("idle");
    await expect(page.getByTestId("tick-display")).toContainText("Tick 0");
    await expect(page.getByTestId("workflow-name")).toBeVisible();
    await expect(page.getByTestId("scenario-select")).toBeVisible();
  });

  test("2. no console errors are emitted while operating the console", async ({ page }) => {
    const errors: string[] = [];
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(msg.text());
    });
    page.on("pageerror", (err) => errors.push(String(err)));
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    await step(page, 4);
    await loadScenario(page, SCENARIO_IDS.compensation);
    await start(page);
    await step(page, 8);
    await loadScenario(page, SCENARIO_IDS.crash);
    await start(page);
    await step(page, 5);
    expect(errors, `console errors: ${errors.join(" | ")}`).toEqual([]);
  });

  test("3. Start transitions the workflow into running with a WORKFLOW_STARTED event", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    await expect(page.getByTestId("status-display")).toHaveText("running");
    await expect(metricValue(page, "eventCount")).toContainText("1");
  });

  test("4. Step Tick advances the virtual clock exactly once", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    await expect(page.getByTestId("tick-display")).toContainText("Tick 0");
    await step(page, 1);
    await expect(page.getByTestId("tick-display")).toContainText("Tick 1");
    await expect(metricValue(page, "tick")).toHaveText("1");
    // the root task A starts on the first tick
    await expect(taskRow(page, "A")).toHaveAttribute("data-status", "running");
    await expect(taskRow(page, "A")).toHaveAttribute("data-attempt", "1");
  });

  test("5. Pause freezes progress and retries", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    await step(page, 1);
    await page.getByTestId("btn-pause").click();
    await expect(page.getByTestId("status-display")).toHaveText("paused");
    const tickBefore = await currentTick(page);
    const eventsBefore = await eventRowCount(page);
    await step(page, 3);
    await expect(page.getByTestId("tick-display")).toContainText(`Tick ${tickBefore}`);
    expect(await eventRowCount(page)).toBe(eventsBefore);
    await expect(taskRow(page, "A")).toHaveAttribute("data-status", "running");
  });

  test("6. Resume continues exactly where it left off", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    await step(page, 2);
    await page.getByTestId("btn-pause").click();
    await step(page, 2);
    await page.getByTestId("btn-resume").click();
    await expect(page.getByTestId("status-display")).toHaveText("running");
    const tickBefore = await currentTick(page);
    await step(page, 1);
    await expect(page.getByTestId("tick-display")).toContainText(`Tick ${tickBefore + 1}`);
  });

  test("14. Cancel stops everything and releases all locks", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.locks);
    await start(page);
    await step(page, 1);
    await expect(metricValue(page, "activeLocks")).toHaveText("2");
    await page.getByTestId("btn-cancel").click();
    await expect(page.getByTestId("status-display")).toHaveText("cancelled");
    await expect(metricValue(page, "activeLocks")).toHaveText("0");
    await expect(metricValue(page, "running")).toHaveText("0");
  });

  test("18. Export produces a valid file that Import restores exactly", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    // run to completion
    for (let i = 0; i < 10; i++) {
      const status = await workflowStatus(page);
      if (status === "succeeded") break;
      await step(page, 1);
    }
    await expect(page.getByTestId("status-display")).toHaveText("succeeded");
    const eventsExported = await metric(page, "eventCount");
    const tickExported = await currentTick(page);

    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByTestId("btn-export").click(),
    ]);
    const filePath = await download.path();
    expect(filePath).toBeTruthy();

    await page.getByTestId("btn-reset").click();
    await expect(page.getByTestId("status-display")).toHaveText("idle");
    await expect(metricValue(page, "eventCount")).toHaveText("0");

    await page.getByTestId("import-file").setInputFiles(filePath!);
    await expect(page.getByTestId("status-display")).toHaveText("succeeded");
    await expect(metricValue(page, "eventCount")).toHaveText(eventsExported);
    expect(await currentTick(page)).toBe(tickExported);
    await expect(taskRow(page, "A")).toHaveAttribute("data-status", "succeeded");
  });

  test("19. an invalid import leaves the current workflow untouched", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    await step(page, 3);
    const tickBefore = await currentTick(page);
    const eventsBefore = await eventRowCount(page);
    const statusBefore = await workflowStatus(page);

    const badPath = join(process.cwd(), "EVIDENCE", "bad-import.json");
    writeFileSync(badPath, JSON.stringify({ schemaVersion: "9.0", definition: {}, events: [], snapshots: [], settings: {} }), "utf8");

    await page.getByTestId("import-file").setInputFiles(badPath);
    await expect(page.getByTestId("command-result")).toContainText("error");
    expect(await currentTick(page)).toBe(tickBefore);
    expect(await eventRowCount(page)).toBe(eventsBefore);
    expect(await workflowStatus(page)).toBe(statusBefore);
  });

  test("20. event filters restrict the timeline to the selected task and type", async ({ page }) => {
    await gotoApp(page);
    await loadScenario(page, SCENARIO_IDS.happy);
    await start(page);
    await step(page, 3);

    // filter by task A
    await page.getByTestId("filter-task").selectOption("A");
    const rows = page.getByTestId("event-row");
    const count = await rows.count();
    expect(count).toBeGreaterThan(0);
    for (let i = 0; i < count; i++) {
      await expect(rows.nth(i)).toHaveAttribute("data-task", "A");
    }

    // combine with type filter TICK_ADVANCED
    await page.getByTestId("filter-type").selectOption("TICK_ADVANCED");
    const count2 = await rows.count();
    for (let i = 0; i < count2; i++) {
      await expect(rows.nth(i)).toHaveAttribute("data-type", "TICK_ADVANCED");
      await expect(rows.nth(i)).toHaveAttribute("data-task", "A");
    }

    // clearing both filters restores all events
    await page.getByTestId("filter-task").selectOption("");
    await page.getByTestId("filter-type").selectOption("");
    const total = await rows.count();
    expect(total).toBeGreaterThanOrEqual(count2);
  });
});
