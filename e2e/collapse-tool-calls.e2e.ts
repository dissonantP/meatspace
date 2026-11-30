import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// A switch above the chat folds each turn, all before its final answer, into one "N steps" row (tasks 254, 257).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

test("the switch folds a whole turn into one row and is remembered", async ({ page }, info) => {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Collapse ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  for (const text of ["read and run", "reply with Done."]) {
    expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
    await expect
      .poll(async () => ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state)
      .toBe("idle");
  }
  await page.goto(`/s/${id}`);
  const calls = chat(page).locator(".ms-tool");
  await expect(calls.first()).toBeVisible();
  const total = await calls.count();
  expect(total).toBeGreaterThan(1);
  const answers = chat(page).locator(".ms-chat-agent");
  const answer = answers.last();
  await expect(answer).toBeVisible();
  await page.getByRole("button", { name: "Chat options" }).click();
  await page.getByRole("switch", { name: "Collapse tool calls" }).check();
  await page.keyboard.press("Escape");
  const group = chat(page).locator(".ms-tool-group");
  const open = group.first();
  await expect(group).toHaveCount(1);
  await expect(group.first()).toHaveText(/\d+ steps?/);
  await expect(answer).toBeVisible();
  await expect(calls).toHaveCount(0);
  for (const [name, size] of [
    ["desktop", { width: 1280, height: 800 }],
    ["phone", { width: 360, height: 780 }],
  ] as const) {
    await page.setViewportSize(size);
    await page.reload();
    await expect(open).toBeVisible();
    await page.screenshot({ path: info.outputPath(`collapsed-${name}.png`) });
    await open.getByRole("button").first().click();
    await expect(calls.first()).toBeVisible();
    await page.screenshot({ path: info.outputPath(`expanded-${name}.png`) });
    await open.getByRole("button").first().click();
  }
});
