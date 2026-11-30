import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for task 103. The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

async function space(page: Page) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Plan QA ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  return ((await created.json()) as { id: string }).id;
}

/** Records every distinct status list the chat's plans show, as they change. */
const watchPlans = (page: Page) =>
  page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { planStates: string[] }).planStates = seen;
    const record = () => {
      for (const list of document.querySelectorAll('ul[aria-label="Plan"]')) {
        const s = [...list.querySelectorAll("li")].map((li) => li.getAttribute("data-status")).join(",");
        if (s && seen.at(-1) !== s) seen.push(s);
      }
    };
    new MutationObserver(record).observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["data-status"],
    });
  });
const planStates = (page: Page) => page.evaluate(() => (window as unknown as { planStates: string[] }).planStates);

test("an agent that thinks and plans, asked from the open chat: thinking collapsed and opening by mouse and keyboard, the plan updating live and surviving a reload", async ({
  page,
}, info) => {
  const id = await space(page);
  await page.goto(`/s/${id}`);
  await watchPlans(page);
  const composer = chat(page).getByRole("textbox");
  await composer.fill("think and plan");
  await composer.press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("planned");

  // The two thinking chunks are one collapsed row with the first line.
  const thoughts = chat(page).locator(".ms-thought");
  await expect(thoughts).toHaveCount(1);
  const thought = chat(page).getByRole("button", { name: /^Thinking/ });
  await expect(thought).toHaveText("Thinking The user wants a plan.");
  await expect(thought).toHaveAttribute("aria-expanded", "false");
  await expect(chat(page).locator(".ms-xrow-out")).toHaveCount(0);
  await expect(chat(page)).not.toContainText("I'll list the steps");

  // One plan for the turn, its three updates replacing it in place, ending with the first step done.
  const plans = chat(page).getByRole("list", { name: "Plan" });
  await expect(plans).toHaveCount(1);
  const entries = plans.first().getByRole("listitem");
  await expect(entries).toHaveCount(3);
  await expect(entries.nth(0)).toHaveAttribute("data-status", "completed");
  await expect(entries.nth(0).getByRole("img", { name: "done" })).toBeVisible();
  await expect(entries.nth(1).getByRole("img", { name: "to do" })).toBeVisible();
  await expect(entries.nth(2).getByRole("img", { name: "to do" })).toBeVisible();
  await expect(entries.nth(0)).toHaveText("Read the notes");
  await expect(entries.nth(2)).toContainText("pages that moved");
  // Nothing scrolls sideways at any width.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(
    await chat(page)
      .locator(".ms-chat-log")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath("collapsed.png") });

  // Mouse: open shows the whole text, close hides it.
  await thought.click();
  await expect(thought).toHaveAttribute("aria-expanded", "true");
  await expect(thought).toHaveText("Thinking");
  const body = chat(page).locator(".ms-thought .ms-xrow-out");
  await expect(body).toContainText("The user wants a plan.");
  await expect(body).toContainText("I'll list the steps, then start on the first one.");
  await page.screenshot({ path: info.outputPath("expanded.png") });
  await thought.click();
  await expect(body).toHaveCount(0);

  // Keyboard: Enter opens, Space closes, focus stays on the row.
  await thought.focus();
  await page.keyboard.press("Enter");
  await expect(body).toContainText("I'll list the steps");
  await expect(thought).toBeFocused();
  await page.keyboard.press("Space");
  await expect(body).toHaveCount(0);
  await expect(thought).toHaveAttribute("aria-expanded", "false");

  // The next turn, live: a second plan with two done and the third in progress.
  await composer.fill("next step");
  await composer.press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("next done");
  await expect(plans).toHaveCount(2);
  const latest = plans.last().getByRole("listitem");
  await expect(latest.nth(0)).toHaveAttribute("data-status", "completed");
  await expect(latest.nth(1)).toHaveAttribute("data-status", "completed");
  await expect(latest.nth(2)).toHaveAttribute("data-status", "in_progress");
  await expect(latest.nth(2).getByRole("img", { name: "in progress" })).toBeVisible();
  // The in-progress mark is coloured apart from the to-do and done marks.
  const colour = (i: number) =>
    latest
      .nth(i)
      .locator(".ms-icon")
      .evaluate((el) => getComputedStyle(el).color);
  expect(await colour(2)).not.toBe(await colour(0));
  // The first turn's plan stays as it was.
  await expect(entries.nth(1)).toHaveAttribute("data-status", "pending");
  await page.screenshot({ path: info.outputPath("next-step.png") });

  // The page saw the statuses change without a reload.
  const states = await planStates(page);
  info.annotations.push({ type: "plan states", description: states.join(" | ") });
  expect(states).toContain("completed,pending,pending");
  expect(states).toContain("completed,completed,in_progress");
  expect(states.length).toBeGreaterThanOrEqual(2);

  // A reload rebuilds the same thing, thinking closed, and it still opens.
  await page.reload();
  await expect(plans).toHaveCount(2);
  await expect(plans.first().locator("[data-status=completed]")).toHaveCount(1);
  await expect(plans.last().locator("[data-status=completed]")).toHaveCount(2);
  await expect(plans.last().locator("[data-status=in_progress]")).toHaveCount(1);
  await expect(thought).toHaveAttribute("aria-expanded", "false");
  await thought.press("Enter");
  await expect(body).toContainText("I'll list the steps");
});

test("the plan updates live in a chat that is already open, from a prompt sent elsewhere", async ({ page }) => {
  const id = await space(page);
  // Start the agent, then open its chat before the plan exists.
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "hi" } })).ok()).toBe(true);
  await page.goto(`/s/${id}`);
  await expect(chat(page).locator(".ms-chat-agent")).toHaveCount(1);
  await expect(chat(page).getByRole("list", { name: "Plan" })).toHaveCount(0);
  await watchPlans(page);
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "think and plan" } })).ok()).toBe(
    true,
  );
  const plan = chat(page).getByRole("list", { name: "Plan" });
  await expect(plan.locator("[data-status=completed]")).toHaveCount(1);
  await expect(chat(page).locator(".ms-thought")).toHaveCount(1);
  expect(await planStates(page)).toContain("completed,pending,pending");
});
