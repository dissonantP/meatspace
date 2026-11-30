import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

async function newSpace(page: Page, name: string) {
  const created = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  expect(created.ok()).toBe(true);
  return ((await created.json()) as { id: string }).id;
}

test("a space opens on the tab it was last on; an explicit tab in the link wins", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const a = await newSpace(page, `Tabs A ${stamp}`);
  const b = await newSpace(page, `Tabs B ${stamp}`);
  await page.goto(`/s/${a}/tasks`);
  await expect(page.getByRole("tab", { name: "Schedules" })).toHaveAttribute("aria-selected", "true");
  await expect(page).toHaveURL(new RegExp(`/s/${a}/tasks`));
  await page.goto(`/s/${b}/chat`);
  await expect(page.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  // A bare link to A goes back to its Tasks tab, and survives a reload.
  await page.goto(`/s/${a}`);
  await expect(page).toHaveURL(new RegExp(`/s/${a}/tasks`));
  await expect(page.getByRole("tab", { name: "Schedules" })).toHaveAttribute("aria-selected", "true");
  // B stays on Chat; an explicit tab wins and is remembered.
  await page.goto(`/s/${b}`);
  await expect(page.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  await page.goto(`/s/${a}/summary`);
  await expect(page.getByRole("tab", { name: "Summary" })).toHaveAttribute("aria-selected", "true");
  await page.goto(`/s/${a}`);
  await expect(page).toHaveURL(new RegExp(`/s/${a}/summary`));
});
