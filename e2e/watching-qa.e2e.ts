import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA flows for task 166: while the App shows a space, it holds GET /api/notifications/watching/:id
// open, so the server sends no alerts about that space (the server side, and that alerts come again
// once the stream closes, is server/src/notify/notifications.flows.test.ts). Here: the App opens the
// stream only while the space is on screen, and the server accepts it.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const stampOf = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 700;
const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const sidebarToggle = (page: Page) => page.getByRole("button", { name: /^Toggle spaces sidebar/ });

async function newSpace(page: Page, name: string) {
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Records every EventSource the page makes, so the test can see which watches are open. */
test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => {
    const opened: EventSource[] = [];
    (window as unknown as { qaSources: EventSource[] }).qaSources = opened;
    const Original = window.EventSource;
    window.EventSource = class extends Original {
      constructor(url: string | URL, init?: EventSourceInit) {
        super(url, init);
        opened.push(this);
      }
    };
  });
});

/** The space ids the page is watching right now (streams the server accepted and that are still open). */
const watching = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { qaSources: EventSource[] }).qaSources
      .filter((s) => s.readyState === EventSource.OPEN && s.url.includes("/api/notifications/watching/"))
      .map((s) => decodeURIComponent(s.url.split("/watching/")[1])),
  );

/** Moves the open App to `path` the way its own links do, so the page (and its record of streams) stays. */
const go = (page: Page, path: string) =>
  page.evaluate((path) => {
    history.pushState({}, "", path);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, path);

const setVisibility = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

test("the App watches the space it shows, and only while it shows it", async ({ page }) => {
  const id = await newSpace(page, `Watched ${stampOf()}`);
  const accepted = page.waitForResponse((r) => r.url().endsWith(`/api/notifications/watching/${id}`));
  await page.goto(`/s/${id}`);
  expect((await accepted).status()).toBe(200);
  await expect.poll(() => watching(page)).toEqual([id]);

  // A background tab or app isn't watching.
  await setVisibility(page, "hidden");
  await expect.poll(() => watching(page)).toEqual([]);
  await setVisibility(page, "visible");
  await expect.poll(() => watching(page)).toEqual([id]);

  // On a phone, the navigator covering the space isn't watching it.
  if (isPhone(page)) {
    await sidebarToggle(page).click();
    await expect(navigator(page)).toBeVisible();
    await expect.poll(() => watching(page)).toEqual([]);
    await sidebarToggle(page).click();
    await expect(navigator(page)).toHaveCount(0);
    await expect.poll(() => watching(page)).toEqual([id]);
  }

  // Still watched after a reload.
  await page.reload();
  await expect.poll(() => watching(page)).toEqual([id]);

  // Another space: only that one is watched.
  const other = await newSpace(page, `Other ${stampOf()}`);
  await go(page, `/s/${other}`);
  await expect.poll(() => watching(page)).toEqual([other]);
  await go(page, `/s/${id}`);
  await expect.poll(() => watching(page)).toEqual([id]);

  // Away from any space, nothing is watched.
  await go(page, "/admin/notifications");
  await expect(page.locator(".ms-admin-section")).toBeVisible();
  await expect.poll(() => watching(page)).toEqual([]);
});

test("a page on another site can't watch a space", async ({ page }) => {
  const id = await newSpace(page, `Muted ${stampOf()}`);
  for (const site of ["same-site", "cross-site", "none"]) {
    const res = await page.request.get(`/api/notifications/watching/${id}`, { headers: { "sec-fetch-site": site } });
    expect(res.status()).toBe(403);
  }
});
