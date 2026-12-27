import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Which machine a space runs on (task 487): a mark in its sidebar row, and its name in its header.

async function create(page: Page, name: string, host?: string) {
  const data = { name, ...(host && { settings: { host, folder: { kind: "existing", path: FAKE_FOLDER } } }) };
  const res = await page.request.post("/api/spaces", { data });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

test("a space on another machine says so, and its row's name stays where a local one's is", async ({ page }, info) => {
  const stamp = `${info.project.name} ${Date.now().toString(36).slice(-4)}`;
  const here = `Here ${stamp}`;
  const there = `Away ${stamp}`;
  await create(page, here);
  const id = await create(page, there, FAKE_HOST);
  await page.goto(`/s/${id}/chat`);
  const header = page.getByRole("region", { name: there }).locator("header");
  await expect(header.getByTitle(`On ${FAKE_HOST}`)).toBeVisible();

  const phone = (page.viewportSize()?.width ?? 0) <= 700;
  if (phone) await page.getByRole("button", { name: /sidebar/i }).click();
  const nav = page.getByRole("complementary", { name: "Navigator" });
  const row = (name: string) => nav.locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  await expect(row(there).getByRole("img", { name: `On ${FAKE_HOST}` })).toBeVisible();
  await expect(row(here).getByRole("img", { name: /^On / })).toHaveCount(0);
  const box = async (name: string) => {
    const b = await nav.getByRole("button", { name, exact: true }).boundingBox();
    return b && { x: b.x, height: b.height };
  };
  expect(await box(there)).toEqual(await box(here));
  await page.screenshot({ path: info.outputPath("machine.png") });
});
