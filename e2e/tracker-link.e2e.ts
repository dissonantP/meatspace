import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";
import { pin, unpinAll } from "./pins";

// Task 454: the tracker's icon in the top bar, between the sidebar toggle and the search icon.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const made: string[] = [];
test.afterEach(async ({ page }) => {
  await unpinAll(page);
  const origin = new URL(page.url()).origin;
  for (const id of made.splice(0)) await page.request.delete(`/api/spaces/${id}`, { headers: { origin } });
});

/** A space waiting on a permission, so What's new counts it. */
async function blockedSpace(page: Page, name: string) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `${name} ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  const { id } = (await res.json()) as { id: string };
  made.push(id);
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "tool" } })).ok()).toBe(true);
  return id;
}

test("the top bar's tracker icon sits after the sidebar toggle and opens the tracker", async ({ page }, info) => {
  const shot = async (name: string) => {
    const path = process.env.QA_SHOTS && `${process.env.QA_SHOTS}/${name}-${info.project.name}.png`;
    if (path) await page.screenshot({ path });
  };
  const phone = (page.viewportSize()?.width ?? 0) <= 700;
  const bar = page.getByRole("banner");
  const toggle = bar.getByRole("button", { name: /^Toggle spaces sidebar/ });
  const tracker = bar.getByRole("button", { name: "Tracker" });
  const search = bar.getByRole("button", { name: "Search spaces" });
  const left = async (l: typeof tracker) => (await l.boundingBox())?.x ?? 0;

  await page.goto("/");
  await expect(tracker).toBeVisible();
  if (!phone) await toggle.click();
  await expect(search).toBeVisible();
  expect(await left(tracker)).toBeGreaterThan(await left(toggle));
  expect(await left(search)).toBeGreaterThan(await left(tracker));
  await shot("no-pins");

  const ids: string[] = [];
  for (const name of ["Garden", "Money", "Kitchen", "Travel"]) ids.push(await blockedSpace(page, name));
  for (const id of ids) await pin(page, id);
  await page.goto(`/s/${ids[0]}`);
  await expect(toggle.locator(".ms-count")).toBeVisible();
  await expect(tracker).toBeInViewport();
  if (phone) await expect(search).toBeHidden();
  await shot("pins");

  await tracker.click();
  await expect(page).toHaveURL(/\/tracker/);
  await expect(tracker).toHaveAttribute("aria-current", "page");
  // Still filled under the pointer: its icon doesn't turn the fill's own color.
  const color = () => tracker.evaluate((e) => getComputedStyle(e).color);
  const filled = await color();
  await tracker.hover();
  expect(await color()).toBe(filled);
  await shot("tracker");

  // From Admin too.
  await bar.getByRole("button", { name: "Admin" }).click();
  await expect(tracker).not.toHaveAttribute("aria-current", "page");
  await tracker.click();
  await expect(page).toHaveURL(/\/tracker/);
});
