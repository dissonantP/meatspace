import { expect, type Page, test } from "@playwright/test";

// QA's flows for task 174: the usage bar read on the smallest phones with its widest values, the task
// manager's RAM as used of total, and its sorting by CPU and memory, kept across its live refresh.
const bar = (page: Page) => page.locator(".ms-statusbar");
const load = (page: Page) => bar(page).getByRole("button", { name: /^CPU \d+%/ });
const dialog = (page: Page) => page.getByRole("dialog", { name: "Task manager" });
const names = (page: Page) => () => dialog(page).locator("tbody .ms-tcol-main").allInnerTexts();

const GB = 1024 ** 3;
const program = (name: string, cpu: number, memory: number) => ({
  id: name,
  name,
  kind: "other",
  processes: 1,
  cpu,
  memory,
});

test("the real task manager reads RAM as used of total, matching the bar", async ({ page }) => {
  test.skip(test.info().project.name === "phone", "a phone's status bar has no load or task manager");
  await page.goto("/");
  await expect(load(page)).toContainText(/RAM [\d.]+ [KMGT]?B used/);
  await load(page).click();
  await expect(dialog(page)).toContainText(/RAM [\d.]+ [KMGT]?B used of [\d.]+ [KMGT]?B/);
  await expect(dialog(page)).not.toContainText(/free/i);
});

test("the sort holds across the live refresh, by header click, the keyboard, and back to CPU", async ({ page }) => {
  test.skip(test.info().project.name === "phone", "a phone's status bar has no load or task manager");
  let polls = 0;
  await page.route("/api/system?programs", (route) => {
    polls++;
    // The second poll on, the busy one grows biggest and the big one goes quiet.
    const later = polls > 1;
    route.fulfill({
      json: {
        cpu: 12,
        cores: 4,
        memory: { used: 2 * GB, total: 8 * GB },
        programs: [
          program("busy", 40, later ? 3 * GB : 1e6),
          program("big", later ? 0 : 1, 2 * GB),
          program("idle", 0, 5e6),
          program("tiny", 5, 1e3),
        ],
      },
    });
  });
  await page.goto("/");
  await load(page).click();
  await expect.poll(names(page)).toEqual(["busy", "tiny", "big", "idle"]);
  // The header cell, not just its button's text, sorts.
  const memory = dialog(page).getByRole("columnheader", { name: "Memory" });
  const box = await memory.boundingBox();
  if (!box) throw new Error("no Memory header");
  await page.mouse.click(box.x + 2, box.y + box.height / 2);
  await expect(memory).toHaveAttribute("aria-sort", "descending");
  await expect.poll(names(page)).toEqual(["big", "idle", "busy", "tiny"]);
  // After a refresh with new numbers it is still sorted by memory, with the new order.
  await expect.poll(names(page), { timeout: 6000 }).toEqual(["busy", "big", "idle", "tiny"]);
  await expect(memory).toHaveAttribute("aria-sort", "descending");
  // CPU by keyboard; programs at the same CPU stay biggest first.
  await dialog(page).getByRole("button", { name: "CPU" }).focus();
  await page.keyboard.press("Enter");
  await expect(dialog(page).getByRole("columnheader", { name: "CPU" })).toHaveAttribute("aria-sort", "descending");
  await expect(memory).not.toHaveAttribute("aria-sort");
  await expect.poll(names(page)).toEqual(["busy", "tiny", "big", "idle"]);
});

test("reopened, the task manager sorts by CPU again", async ({ page }) => {
  test.skip(test.info().project.name === "phone", "a phone's status bar has no load or task manager");
  await page.goto("/");
  await load(page).click();
  await dialog(page).getByRole("button", { name: "Memory" }).click();
  await dialog(page).getByRole("button", { name: "Close" }).click();
  await load(page).click();
  await expect(dialog(page).getByRole("columnheader", { name: "CPU" })).toHaveAttribute("aria-sort", "descending");
  const memories = await dialog(page).locator("tbody td.ms-tcol-num:last-child").allInnerTexts();
  expect(memories.length).toBeGreaterThan(0);
});
