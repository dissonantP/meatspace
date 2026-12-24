import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";
import { pinRow, unpinAll } from "./pins";

// Task 425: a space's tabs pinned to the top bar, and listed in the sidebar's Pinned mode.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const made: string[] = [];
test.afterEach(async ({ page }) => {
  await unpinAll(page);
  // Deleted, so their plain names are free for the next run.
  for (const id of made.splice(0)) await page.request.delete(`/api/spaces/${id}`, { headers: await origin(page) });
});
const origin = async (page: Page) => ({ origin: new URL(page.url()).origin });

/** A space with its own folder and a site. */
async function siteSpace(page: Page, name: string, color: string) {
  const path = join(projectsFixture, `pins-${name}-${Date.now().toString(36)}`);
  mkdirSync(path, { recursive: true });
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path }, color } },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  made.push(id);
  expect((await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } })).ok()).toBe(true);
  return { id, name };
}

test("tabs are pinned by their button, and open from the top bar and the sidebar", async ({ page }, info) => {
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`shot-${name}.png`) });
  const phone = (page.viewportSize()?.width ?? 0) <= 700;
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  const row = pinRow(page);
  const first = await siteSpace(page, "Money", "green");
  const second = await siteSpace(page, "Garden", "violet");
  const site = row.getByRole("button", { name: "Money, Site", exact: true });
  const files = row.getByRole("button", { name: "Money, Files", exact: true });
  const other = row.getByRole("button", { name: "Garden, Site", exact: true });
  const opens = row.locator(".ms-pin-open");

  await page.goto(`/s/${first.id}/site`);
  await expect(page.locator("iframe.ms-site-frame")).toBeVisible();
  // Opening a tab doesn't pin it.
  await expect(row).toBeHidden();
  await page.getByRole("button", { name: "Pin Site tab" }).click();
  await expect(site).toBeVisible();
  await page.goto(`/s/${first.id}/files`);
  await page.getByRole("button", { name: "Pin Files tab" }).click();
  await expect(files).toBeVisible();
  await page.goto(`/s/${second.id}/site`);
  await page.getByRole("button", { name: "Pin Site tab" }).click();
  await expect(opens).toHaveCount(3);
  await expect(page.locator("header.ms-topbar")).toHaveCount(1);
  await shot("pins");
  // More than fit on a phone: the strip scrolls, not the page, and the open one is in view.
  await expect(row.locator('[aria-current="page"]')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  await site.click();
  await expect(page).toHaveURL(new RegExp(`/s/${first.id}/site`));
  await expect(row.locator('[aria-current="page"] .ms-pin-open')).toHaveAccessibleName("Money, Site");

  await other.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Move left" })).toBeVisible();
  await shot("menu");
  await page.getByRole("menuitem", { name: "Move left" }).click();
  await expect(opens.nth(1)).toHaveAccessibleName("Garden, Site");

  // The sidebar's Pinned mode lists the same pins.
  if (phone) await toggle.click();
  const navigator = page.getByRole("complementary", { name: "Navigator" });
  await navigator.getByTitle("Pinned", { exact: true }).click();
  await expect(navigator.locator(".ms-row")).toHaveCount(3);
  await shot("sidebar");
  await navigator.locator(".ms-row", { hasText: "Files" }).getByRole("button", { name: "Money", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${first.id}/files`));
  if (phone) await toggle.click();
  await navigator.getByRole("button", { name: "Unpin Money, Files" }).click();
  await expect(files).toBeHidden();
  await expect(navigator.locator(".ms-row")).toHaveCount(2);

  await unpinAll(page);
  await expect(row).toBeHidden();
});
