import { expect, type Locator, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
export const EVIDENCE_DIR = join(__dirname, "..", "EVIDENCE");
export const SCREENSHOTS_DIR = join(EVIDENCE_DIR, "screenshots");

export function ensureEvidenceDirs(): void {
  mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  mkdirSync(EVIDENCE_DIR, { recursive: true });
}

export const SCENARIO_IDS = {
  happy: "scenario-1-happy-dag",
  retry: "scenario-2-retry-recovery",
  backoff: "scenario-3-backoff-ladder",
  locks: "scenario-4-lock-contention",
  timeout: "scenario-5-timeout-retry",
  independent: "scenario-6-continue-independent",
  compensation: "scenario-7-compensation",
  crash: "scenario-8-crash-recovery",
};

export async function gotoApp(page: Page): Promise<void> {
  await page.goto("/");
}

export async function loadScenario(page: Page, id: string): Promise<void> {
  await page.getByTestId("scenario-select").selectOption(id);
  await page.getByTestId("btn-load-scenario").click();
}

export async function start(page: Page): Promise<void> {
  await page.getByTestId("btn-start").click();
}

export async function step(page: Page, count = 1): Promise<void> {
  for (let i = 0; i < count; i++) {
    // force click: when the workflow is paused or terminal the step button is
    // disabled and a normal click would hang on the enabled-actionability check.
    await page.getByTestId("btn-step").click({ force: true, noWaitAfter: true });
  }
}

export async function runUntil(page: Page, expected: string[], maxSteps = 80): Promise<string> {
  for (let i = 0; i < maxSteps; i++) {
    const status = (await page.getByTestId("status-display").textContent())?.trim() ?? "";
    if (expected.includes(status)) return status;
    const enabled = await page.getByTestId("btn-step").isEnabled().catch(() => false);
    if (enabled) {
      await page.getByTestId("btn-step").click();
    } else {
      return status;
    }
  }
  return (await page.getByTestId("status-display").textContent())?.trim() ?? "";
}

export async function workflowStatus(page: Page): Promise<string> {
  return (await page.getByTestId("status-display").textContent())?.trim() ?? "";
}

export async function currentTick(page: Page): Promise<number> {
  const text = (await page.getByTestId("tick-display").textContent()) ?? "";
  const m = text.match(/Tick (\d+)/);
  return m ? Number(m[1]) : -1;
}

export function metricValue(page: Page, name: string): Locator {
  return page.getByTestId(`metric-${name}`).locator(".metric-value");
}

export async function metric(page: Page, name: string): Promise<string> {
  return (await metricValue(page, name).textContent()) ?? "";
}

export function taskRow(page: Page, id: string): Locator {
  return page.getByTestId(`task-row-${id}`);
}

export async function taskStatus(page: Page, id: string): Promise<string> {
  return (await taskRow(page, id).getAttribute("data-status")) ?? "";
}

export async function taskAttempt(page: Page, id: string): Promise<number> {
  const v = await taskRow(page, id).getAttribute("data-attempt");
  return v === null ? 0 : Number(v);
}

export async function taskNextRetry(page: Page, id: string): Promise<string> {
  return (await taskRow(page, id).getAttribute("data-nextretry")) ?? "";
}

export async function taskFailureReason(page: Page, id: string): Promise<string> {
  return (await taskRow(page, id).getAttribute("data-failurereason")) ?? "";
}

export async function eventRowCount(page: Page): Promise<number> {
  return page.getByTestId("event-row").count();
}

export async function visibleEventSequences(page: Page): Promise<number[]> {
  const rows = page.getByTestId("event-row");
  const count = await rows.count();
  const seqs: number[] = [];
  for (let i = 0; i < count; i++) {
    const s = await rows.nth(i).getAttribute("data-sequence");
    if (s !== null) seqs.push(Number(s));
  }
  return seqs;
}

export async function eventRowTexts(page: Page): Promise<string[]> {
  const rows = page.getByTestId("event-row");
  const count = await rows.count();
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push((await rows.nth(i).textContent()) ?? "");
  }
  return out;
}

export async function lastEventRowText(page: Page): Promise<string> {
  const rows = page.getByTestId("event-row");
  const count = await rows.count();
  if (count === 0) return "";
  return (await rows.nth(count - 1).textContent()) ?? "";
}

export async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => {
    return {
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    };
  });
  expect(overflow.scrollWidth, `scrollWidth=${overflow.scrollWidth} clientWidth=${overflow.clientWidth}`).toBeLessThanOrEqual(
    overflow.clientWidth + 1,
  );
}
