import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

test("thinking is one row that opens to its text, and the plan shows each entry's status as it changes", async ({
  page,
}, info) => {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Plan ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  const prompt = async (text: string) =>
    expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
  // The fake agent thinks, writes three steps and finishes the first.
  await prompt("think and plan");
  await page.goto(`/s/${id}`);
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("planned");

  const thought = chat(page).getByRole("button", { name: /^Thinking/ });
  await expect(thought).toHaveText("Thinking The user wants a plan.");
  await expect(thought).toHaveAttribute("aria-expanded", "false");
  await expect(chat(page).locator(".ms-xrow-out")).toHaveCount(0);

  const plan = chat(page).getByRole("list", { name: "Plan" });
  const statuses = () =>
    plan.getByRole("listitem").evaluateAll((els) => els.map((el) => el.getAttribute("data-status")));
  await expect(plan.getByRole("listitem")).toHaveCount(3);
  expect(await statuses()).toEqual(["completed", "pending", "pending"]);
  await expect(plan.getByRole("img", { name: "done" })).toHaveCount(1);
  // A long entry wraps so it reads whole, its mark on the first line, and the chat never scrolls sideways.
  const rowH = await plan
    .locator(".ms-icon")
    .first()
    .evaluate((el) => el.getBoundingClientRect().height);
  const long = plan.getByRole("listitem").nth(2);
  await expect(long).toContainText("pages that moved");
  const text = long.locator(".ms-row-text");
  expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  if (info.project.name === "phone") expect((await long.boundingBox())?.height).toBeGreaterThan(rowH * 1.5);
  const [mark, line] = await Promise.all([long.locator(".ms-icon").boundingBox(), text.boundingBox()]);
  expect(Math.abs((mark?.y ?? 0) - (line?.y ?? 0))).toBeLessThanOrEqual(1);
  expect(
    await chat(page)
      .locator(".ms-chat-log")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath("collapsed.png") });

  // Opening the thinking shows the whole text; closing hides it.
  await thought.click();
  await expect(thought).toHaveAttribute("aria-expanded", "true");
  await expect(chat(page).locator(".ms-xrow-out")).toContainText("I'll list the steps");
  // Open, the row is just its name, so the first line isn't shown twice.
  await expect(thought).toHaveText("Thinking");
  await page.screenshot({ path: info.outputPath("expanded.png") });
  await thought.press("Enter");
  await expect(chat(page).locator(".ms-xrow-out")).toHaveCount(0);

  // The next turn's plan updates live in the open chat, as its own list after the new message.
  await prompt("next step");
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("next done");
  const latest = chat(page).getByRole("list", { name: "Plan" }).last();
  await expect(latest.locator("[data-status=completed]")).toHaveCount(2);
  await expect(latest.getByRole("img", { name: "in progress" })).toHaveCount(1);

  // A reload rebuilds both, thinking still closed.
  await page.reload();
  await expect(thought).toHaveAttribute("aria-expanded", "false");
  await expect(chat(page).getByRole("list", { name: "Plan" })).toHaveCount(2);
});
