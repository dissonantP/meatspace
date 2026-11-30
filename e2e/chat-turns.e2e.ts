import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Each turn (your message and what the agent did after it) sits in a box of its own, and tool rows are compact (task 252).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

test("each turn is boxed, and tool rows are shorter than other rows", async ({ page }, info) => {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Turns ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  for (const text of ["read and run", "reply with Done.", "read and run"]) {
    expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
    await expect
      .poll(async () => ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state)
      .toBe("idle");
  }
  await page.goto(`/s/${id}`);
  await expect(chat(page).locator(".ms-chat-turn")).toHaveCount(3);
  const tool = await chat(page).locator(".ms-tool .ms-row").first().boundingBox();
  const row = await page.locator(".ms-dock .ms-row, .ms-tabs").first().boundingBox();
  expect(tool?.height).toBeLessThan(row?.height ?? 0);
  for (const [name, size] of [
    ["desktop", { width: 1280, height: 800 }],
    ["phone", { width: 360, height: 780 }],
  ] as const) {
    await page.setViewportSize(size);
    await page.goto(`/s/${id}`);
    await expect(chat(page).locator(".ms-chat-turn")).toHaveCount(3);
    await page.screenshot({ path: info.outputPath(`turns-${name}.png`) });
  }
});
