import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const sidebarToggle = (page: Page) => page.getByRole("button", { name: /^Toggle spaces sidebar/ });
const modeToggle = (page: Page) => navigator(page).getByRole("radiogroup", { name: "Navigator mode" });
const row = (page: Page, name: string) =>
  navigator(page)
    .locator(".ms-nav-list .ms-row")
    .filter({ has: page.getByRole("button", { name, exact: true }) });
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 700;
// Screenshots for QA to look at, kept out of test-results (which each run clears).
const SHOTS = process.env.QA_SHOTS ?? "test-results";
const stampOf = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name,
      ...(parentId && { parentId }),
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
const prompt = async (page: Page, id: string, text: string) =>
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
const newUpdates = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { newUpdates: boolean }).newUpdates;
const settled = async (page: Page, id: string) =>
  expect
    .poll(async () => ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state)
    .not.toBe("working");

/**
 * Opens the navigator if it's closed (a phone starts with it closed when a space is open), by the
 * toggle's state, which is there before the navigator renders.
 */
async function showNavigator(page: Page) {
  const toggle = sidebarToggle(page);
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(navigator(page)).toBeVisible();
}

test("reasons and paths: nested, top-level, and the API agrees", async ({ page }) => {
  const s = stampOf();
  const top = await newSpace(page, `Top ${s}`);
  const mid = await newSpace(page, `Mid ${s}`, top);
  const leaf = await newSpace(page, `Leaf ${s}`, mid);
  const solo = await newSpace(page, `Solo ${s}`);
  await prompt(page, leaf, "hello");
  await prompt(page, solo, "hello");
  await prompt(page, mid, "tool");
  await settled(page, leaf);
  await settled(page, solo);

  await page.goto("/?mode=whats-new");
  await expect(row(page, `Leaf ${s}`)).toContainText(`new updates · Top ${s} / Mid ${s}`);
  await expect(row(page, `Solo ${s}`)).toContainText("new updates · Home");
  await expect(row(page, `Mid ${s}`)).toContainText(`blocked · Top ${s}`);
  await expect(row(page, `Top ${s}`)).toHaveCount(0);
  await page.screenshot({ path: `${SHOTS}/qa-096-reasons-${page.viewportSize()?.width}.png` });

  // The API's list has the same spaces with the same reasons.
  const api = (await (await page.request.get("/api/spaces/whats-new")).json()) as {
    id: string;
    reason: string;
    path: string[];
  }[];
  const mine = api.filter((e) => [leaf, solo, mid].includes(e.id));
  expect(Object.fromEntries(mine.map((e) => [e.id, e.reason]))).toEqual({
    [leaf]: "new_updates",
    [solo]: "new_updates",
    [mid]: "blocked",
  });
});

test("count on the toggle in Columns mode; mode survives reload; keyboard switches modes", async ({ page }) => {
  const s = stampOf();
  const a = await newSpace(page, `Kb ${s}`);
  await prompt(page, a, "hello");
  await settled(page, a);

  await page.goto("/");
  await showNavigator(page);
  await expect(modeToggle(page).getByRole("radio", { name: "Columns" })).toBeChecked();
  await expect(modeToggle(page).locator(".ms-count")).toHaveText(/^[1-9]\d*$/);
  await expect(sidebarToggle(page).locator(".ms-count")).toHaveText(/^[1-9]\d*$/);
  await page.screenshot({ path: `${SHOTS}/qa-096-columns-${page.viewportSize()?.width}.png` });

  // The radios: focus the checked one, arrow through Folders to What's new.
  await modeToggle(page).getByRole("radio", { name: "Columns" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(modeToggle(page).getByRole("radio", { name: "Folders" })).toBeChecked();
  await page.keyboard.press("ArrowRight");
  await expect(modeToggle(page).getByRole("radio", { name: /What's new/ })).toBeChecked();
  await expect(row(page, `Kb ${s}`)).toBeVisible();
  await expect(page).toHaveURL(/mode=whats-new/);

  await page.reload();
  await showNavigator(page);
  await expect(modeToggle(page).getByRole("radio", { name: /What's new/ })).toBeChecked();
  await expect(row(page, `Kb ${s}`)).toBeVisible();

  await modeToggle(page)
    .getByRole("radio", { name: /What's new/ })
    .focus();
  await page.keyboard.press("ArrowLeft");
  await expect(modeToggle(page).getByRole("radio", { name: "Folders" })).toBeChecked();
  await page.keyboard.press("ArrowRight");

  // Keyboard open of a row: Tab to it and press Enter.
  await row(page, `Kb ${s}`)
    .getByRole("button", { name: `Kb ${s}` })
    .focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/s/${a}/summary`));
  await expect.poll(() => newUpdates(page, a)).toBe(false);
  // The mode stays What's new after opening.
  await expect(page).toHaveURL(/mode=whats-new/);
});

test("opening a blocked space from What's new keeps it listed and doesn't go to Summary", async ({ page }) => {
  const s = stampOf();
  const b = await newSpace(page, `Blk ${s}`);
  await prompt(page, b, "tool");
  await page.goto("/?mode=whats-new");
  await expect(row(page, `Blk ${s}`)).toContainText("blocked · Home");
  await row(page, `Blk ${s}`)
    .getByRole("button", { name: `Blk ${s}`, exact: true })
    .click();
  await expect(page).toHaveURL(new RegExp(`/s/${b}`));
  expect(page.url()).not.toContain("/summary");
  await showNavigator(page);
  await expect(row(page, `Blk ${s}`)).toBeVisible();
});

test("a turn ending while you watch the open space never lists it", async ({ page }) => {
  const s = stampOf();
  const w = await newSpace(page, `Watch ${s}`);
  await prompt(page, w, "hello");
  await settled(page, w);
  await page.goto(`/s/${w}?mode=whats-new`);
  await expect.poll(() => newUpdates(page, w)).toBe(false);
  if (!isPhone(page)) await expect(navigator(page)).toBeVisible();

  // Watch the list in the page itself for 8 s (two polls and then some): the space must never show.
  // Each entry is [ms after the prompt it appeared, ms it stayed listed].
  await page.evaluate((name) => {
    const w = window as unknown as { qaShown: [number, number][] };
    w.qaShown = [];
    const t0 = performance.now();
    let since: number | undefined;
    const listed = () =>
      [...document.querySelectorAll('[aria-label="Navigator"] .ms-nav-list .ms-row')].some((r) =>
        r.textContent?.startsWith(name),
      );
    new MutationObserver(() => {
      const now = performance.now() - t0;
      if (listed() && since === undefined) since = now;
      else if (!listed() && since !== undefined) {
        w.qaShown.push([Math.round(since), Math.round(now - since)]);
        since = undefined;
      }
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  }, `Watch ${s}`);
  await prompt(page, w, "hello again");
  await page.waitForTimeout(8000);
  const shown = await page.evaluate(() => (window as unknown as { qaShown: [number, number][] }).qaShown);
  expect(shown, "[ms after the prompt, ms listed] for each time the watched space was listed").toEqual([]);
  expect(await newUpdates(page, w)).toBe(false);
});

test("a turn ending in a background tab keeps its updates until you look", async ({ page }) => {
  const s = stampOf();
  const w = await newSpace(page, `Bg ${s}`);
  await page.goto(`/s/${w}?mode=whats-new`);
  // Hide the page as a background tab would.
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await prompt(page, w, "hello");
  await settled(page, w);
  await page.waitForTimeout(7000);
  expect(await newUpdates(page, w)).toBe(true);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect.poll(() => newUpdates(page, w)).toBe(false);
});

test("phone: the navigator covering the space keeps its updates until it closes", async ({ page }) => {
  test.skip(!isPhone(page), "phone only");
  const s = stampOf();
  const w = await newSpace(page, `Cov ${s}`);
  await page.goto(`/s/${w}?mode=whats-new`);
  await showNavigator(page);
  await prompt(page, w, "hello");
  await settled(page, w);
  await expect(row(page, `Cov ${s}`)).toContainText("new updates · Home");
  expect(await newUpdates(page, w)).toBe(true);
  await page.screenshot({ path: `${SHOTS}/qa-096-phone-covered.png` });
  await sidebarToggle(page).click();
  await expect(navigator(page)).toHaveCount(0);
  await expect.poll(() => newUpdates(page, w)).toBe(false);
  await page.screenshot({ path: `${SHOTS}/qa-096-phone-closed.png` });
});
