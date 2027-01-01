import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

// Task 231: the Site tab keeps its state when you switch tabs, and comes back to its page and scroll.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const frame = (page: Page) => page.frameLocator("iframe.ms-site-frame");

async function space(page: Page, name: string, pages: Record<string, string>) {
  const path = join(projectsFixture, unique("keep"));
  mkdirSync(path, { recursive: true });
  const res = await page.request.post("/api/spaces", {
    data: { name: unique(name), settings: { folder: { kind: "existing", path } } },
  });
  expect(res.status(), await res.text()).toBe(201);
  const id = ((await res.json()) as { id: string }).id;
  await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } });
  for (const [file, body] of Object.entries(pages)) writeFileSync(join(path, "site", file), body);
  return { id, path };
}

/** Waits until the page has recorded the scroll it's at (it does on its scroll event), before leaving. */
const settle = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const y = document.querySelector("iframe")?.contentWindow?.scrollY ?? 0;
        const saved = JSON.parse(localStorage.getItem("meatspace.siteState") ?? "{}");
        return y > 0 && Object.values<{ scroll: number }>(saved).some((s) => s.scroll === y);
      }),
    )
    .toBe(true);

/** Scrolls the site to its bottom, as a reader would; returns where that is. */
const toBottom = (page: Page) =>
  page.evaluate(() => {
    const w = document.querySelector("iframe")?.contentWindow;
    // Not the very bottom: a banner that comes or goes changes the frame's height, and so how far it scrolls.
    w?.scrollTo(0, 1500);
    return w?.scrollY ?? 0;
  });
/** Where the site is scrolled to (the frame's height can differ a little between visits, so not what's in view). */
const scrollOf = (page: Page) => page.evaluate(() => document.querySelector("iframe")?.contentWindow?.scrollY ?? 0);

const TALL = `<a href="two.html">Two</a><input id="f"><div style="height:3000px"></div><p id="end">end</p>`;

test("switching tabs keeps the site's typed text and scroll", async ({ page }) => {
  const { id } = await space(page, "Keep", { "index.html": TALL });
  await page.goto(`/s/${id}/site`);
  await frame(page).locator("#f").fill("typed");
  const y = await toBottom(page);
  await settle(page);
  await page.getByRole("tab", { name: "Workflows" }).click();
  await expect(page.locator("iframe.ms-site-frame")).toBeHidden();
  await page.getByRole("tab", { name: "Site" }).click();
  await expect(frame(page).locator("#f")).toHaveValue("typed");
  await expect.poll(() => scrollOf(page)).toBe(y);
});

test("leaving the space and coming back (even after a reload) returns to the page and scroll", async ({ page }) => {
  const { id } = await space(page, "Back", {
    "index.html": TALL,
    "two.html": `<h1>Two</h1><div style="height:3000px"></div><p id="end">end</p>`,
  });
  const other = await space(page, "Other", { "index.html": "<p>other</p>" });
  await page.goto(`/s/${id}/site`);
  await frame(page).getByRole("link", { name: "Two" }).click();
  await expect(frame(page).getByRole("heading", { name: "Two" })).toBeVisible();
  const y = await toBottom(page);
  await settle(page);
  await page.goto(`/s/${other.id}/site`);
  await expect(frame(page).getByText("other")).toBeVisible();
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.reload();
  await page.goto(`/s/${id}/site`);
  await expect(frame(page).getByRole("heading", { name: "Two" })).toBeVisible();
  await expect.poll(() => scrollOf(page)).toBe(y);
});

test("a remembered page that's gone falls back to the site's index", async ({ page }) => {
  const { id, path } = await space(page, "Gone", {
    "index.html": '<h1>Index</h1><a href="two.html">Two</a>',
    "two.html": "<h1>Two</h1>",
  });
  await page.goto(`/s/${id}/site`);
  await frame(page).getByRole("link", { name: "Two" }).click();
  await expect(frame(page).getByRole("heading", { name: "Two" })).toBeVisible();
  await page.goto(`/s/${id}/chat`);
  rmSync(join(path, "site/two.html"));
  await page.goto(`/s/${id}/site`);
  await expect(frame(page).getByRole("heading", { name: "Index" })).toBeVisible();
});
