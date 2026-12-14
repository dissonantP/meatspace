import { expect, type Page, test } from "@playwright/test";

/** Creates a top-level space through the API and returns its id. */
async function newSpace(page: Page, title: string) {
  const res = await page.request.post("/api/spaces", { data: { name: title } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** With no space open, the empty pattern shows; on a phone the navigator shows in its place. */
const nothingOpen = (page: Page) =>
  (page.viewportSize()?.width ?? 0) > 700
    ? page.getByText("No space open")
    : page.getByRole("complementary", { name: "Navigator" });

/** A fresh App opens Home in the dock; closing it leaves nothing open. */
async function startEmpty(page: Page) {
  await page.goto("/");
  await page.getByRole("navigation", { name: "Open spaces" }).getByRole("button", { name: "Close Home" }).click();
  await expect(nothingOpen(page)).toBeVisible();
}

/** Opens a space the way a link inside the App does, without reloading the page. */
const open = (page: Page, id: string) =>
  page.evaluate((path) => {
    history.pushState({}, "", path);
    dispatchEvent(new PopStateEvent("popstate"));
  }, `/s/${id}`);

test("the dock lists opened spaces, switches between them and closes them", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const names = ["Alpha", "Beta", "Gamma"].map((n) => `${n} ${stamp}`);
  const ids = [];
  for (const n of names) ids.push(await newSpace(page, n));

  await startEmpty(page);
  const dock = page.getByRole("navigation", { name: "Open spaces" });

  const items = dock.locator(".ms-dock-item");
  // Each opens in the preview tab; a double click on it pins it.
  for (const [i, id] of ids.entries()) {
    await open(page, id);
    await items.nth(i).locator(".ms-dock-open").dblclick();
    await expect(items.nth(i)).not.toHaveClass(/preview/);
  }
  await expect(items).toHaveCount(3);
  for (const [i, n] of names.entries()) await expect(items.nth(i)).toContainText(n);
  await expect(items.nth(0).getByRole("img", { name: "idle" })).toBeVisible();
  await expect(items.nth(2)).toHaveAttribute("aria-current", "page");

  // Click switches.
  await items.nth(0).locator(".ms-dock-open").click();
  await expect(page.getByRole("heading", { name: names[0] })).toBeVisible();
  await expect(items.nth(0)).toHaveAttribute("aria-current", "page");

  // Closing the open space opens the next one along.
  await dock.getByRole("button", { name: `Close ${names[0]}` }).click();
  await expect(items).toHaveCount(2);
  await expect(page.getByRole("heading", { name: names[1] })).toBeVisible();

  // Closing one that isn't open leaves the open one.
  await dock.getByRole("button", { name: `Close ${names[2]}` }).click();
  await expect(items).toHaveCount(1);
  await expect(page.getByRole("heading", { name: names[1] })).toBeVisible();

  // Closing the last one shows the empty pattern.
  await dock.getByRole("button", { name: `Close ${names[1]}` }).click();
  await expect(items).toHaveCount(0);
  await expect(nothingOpen(page)).toBeVisible();
});

test("opening a space previews it in one italic tab that the next replaces, until it is pinned", async ({ page }) => {
  const stamp = Date.now().toString(36);
  const names = ["Alpha", "Beta"].map((n) => `${n} ${stamp}`);
  const ids = [];
  for (const n of names) ids.push(await newSpace(page, n));

  await startEmpty(page);
  const dock = page.getByRole("navigation", { name: "Open spaces" });
  const items = dock.locator(".ms-dock-item");

  await open(page, ids[0]);
  await expect(items).toHaveCount(1);
  await expect(items.first()).toHaveClass(/preview/);
  await open(page, ids[1]);
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText(names[1]);

  // The preview isn't pinned: the Pinned list doesn't have it until it's pinned.
  await page.getByTitle("Pinned", { exact: true }).click();
  await expect(page.getByText("Nothing pinned")).toBeVisible();
  await items.first().locator(".ms-dock-open").dblclick();
  await expect(items.first()).not.toHaveClass(/preview/);
  await expect(page.getByRole("button", { name: `Unpin ${names[1]}` })).toBeVisible();
  await open(page, ids[0]);
  await expect(items).toHaveCount(2);
  await expect(items.nth(1)).toHaveClass(/preview/);
});

test("a space that doesn't exist never joins the dock", async ({ page }) => {
  const name = `Lone ${Date.now().toString(36)}`;
  const id = await newSpace(page, name);
  await startEmpty(page);
  const items = page.getByRole("navigation", { name: "Open spaces" }).locator(".ms-dock-item");
  await open(page, id);
  await open(page, "missing-space");
  await expect(page.getByText("This space doesn’t exist")).toBeVisible();
  await expect(items).toHaveCount(1);
  // Closing the only real space shows the empty pattern, not the missing one.
  await items.first().locator(".ms-dock-open").click();
  await page.getByRole("button", { name: `Close ${name}` }).click();
  await expect(nothingOpen(page)).toBeVisible();
});

test("the top bar has the sidebar toggle and no wordmark, leaving the room to the dock", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByRole("button", { name: "Toggle spaces sidebar" })).toBeVisible();
  await expect(page.locator(".ms-topbar")).not.toContainText("meatspace");
});

test("on a phone the dock scrolls sideways, keeps the open space in view, and the page doesn't scroll", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "phone", "phone only");
  const stamp = Date.now().toString(36);
  const names = ["One", "Two", "Three", "Four", "Five", "Six"].map((n) => `${n} long space name ${stamp}`);
  const ids = [];
  for (const n of names) ids.push(await newSpace(page, n));
  await startEmpty(page);
  const dock = page.getByRole("navigation", { name: "Open spaces" });
  const current = dock.locator('.ms-dock-item[aria-current="page"]');
  for (const [i, name] of names.entries()) {
    await open(page, ids[i] as string);
    await expect(current).toContainText(name);
    // The space just opened is the one the dock shows, not scrolled out of sight.
    // Nearly whole: the dock sits at a fractional x, so a sub-pixel can be cut; the check below allows 1px.
    await expect(current).toBeInViewport({ ratio: 0.99 });
    await expect
      .poll(() =>
        current.evaluate((el) => {
          const bar = el.parentElement?.getBoundingClientRect();
          const item = el.getBoundingClientRect();
          return !!bar && item.left >= bar.left - 1 && item.right <= bar.right + 1;
        }),
      )
      .toBe(true);
  }
  const { scroll, client } = await dock.evaluate((el) => ({ scroll: el.scrollWidth, client: el.clientWidth }));
  expect(scroll).toBeGreaterThan(client);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
