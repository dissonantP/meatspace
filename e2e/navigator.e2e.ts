import { expect, type Page, test } from "@playwright/test";

/** Creates a space through the API and returns its id. */
async function newSpace(page: Page, title: string, parentId: string | null = null) {
  const res = await page.request.post("/api/spaces", { data: { name: title, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** A parent with two children, the first of which has a child of its own. */
async function tree(page: Page) {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const names = {
    parent: `Parent ${stamp}`,
    design: `Design ${stamp}`,
    server: `Server ${stamp}`,
    mocks: `Mocks ${stamp}`,
  };
  const parent = await newSpace(page, names.parent);
  const design = await newSpace(page, names.design, parent);
  await newSpace(page, names.server, parent);
  await newSpace(page, names.mocks, design);
  return { ...names, parentId: parent };
}

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const toggle = (page: Page) => page.getByRole("button", { name: "Toggle spaces sidebar" });
const row = (page: Page, name: string) => navigator(page).locator(".ms-row", { hasText: name });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.removeItem("meatspace.navigatorWidth");
    localStorage.removeItem("meatspace.dock");
  });
});

test.describe("on a wider screen", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) <= 700, "on a phone the navigator takes the whole screen");

  test("a chevron drills in, a name opens the space, Up goes back", async ({ page }) => {
    const n = await tree(page);
    await page.reload();
    await expect(navigator(page)).toBeVisible();

    // The top level: the parent, with a chevron since it has subspaces.
    await row(page, n.parent).getByRole("button", { name: "Show subspaces" }).click();
    await expect(row(page, n.parent)).toHaveClass(/raised/);
    await expect(row(page, n.design)).toBeVisible();
    await expect(row(page, n.server)).toBeVisible();
    await expect(row(page, n.server).getByRole("button", { name: "Show subspaces" })).toHaveCount(0);
    await expect(row(page, n.server).getByRole("img", { name: "Needs you" })).toHaveCount(0);

    // A space without subspaces opens and the list stays.
    await row(page, n.server).getByRole("button", { name: n.server }).click();
    await expect(page.getByRole("heading", { name: n.server })).toBeVisible();
    await expect(row(page, n.server)).toHaveClass(/selected/);
    await expect(row(page, n.parent)).toHaveClass(/raised/);

    // One with subspaces opens and becomes the root.
    await row(page, n.design).getByRole("button", { name: n.design }).click();
    await expect(page.getByRole("heading", { name: n.design })).toBeVisible();
    await expect(row(page, n.design)).toHaveClass(/raised/);
    await expect(row(page, n.mocks)).toBeVisible();
    await expect(row(page, n.server)).toHaveCount(0);

    await navigator(page).getByRole("button", { name: "Up", exact: true }).click();
    await expect(row(page, n.parent)).toHaveClass(/raised/);
    await navigator(page).getByRole("button", { name: "Up", exact: true }).click();
    await expect(navigator(page).getByRole("button", { name: "Up", exact: true })).toHaveCount(0);
    await expect(row(page, n.parent)).not.toHaveClass(/raised/);
  });

  test("the root's ancestors show as a breadcrumb above it, each drilling there", async ({ page }) => {
    const n = await tree(page);
    await page.reload();
    const crumbs = navigator(page).getByRole("navigation", { name: "Root's parent spaces" });
    await expect(crumbs).toHaveCount(0);

    await row(page, n.parent).getByRole("button", { name: "Show subspaces" }).click();
    await row(page, n.design).getByRole("button", { name: "Show subspaces" }).click();
    await expect(row(page, n.design)).toHaveClass(/raised/);
    await expect(crumbs.getByRole("button")).toHaveText(["Home", n.parent]);

    await crumbs.getByRole("button", { name: n.parent }).click();
    await expect(row(page, n.parent)).toHaveClass(/raised/);
    await expect(crumbs.getByRole("button")).toHaveText(["Home"]);
    await crumbs.getByRole("button", { name: "Home" }).click();
    await expect(crumbs).toHaveCount(0);
    await expect(row(page, n.parent)).not.toHaveClass(/raised/);
  });

  test("the navigator moves to a space opened elsewhere: on reload, and from the dock", async ({ page }) => {
    const n = await tree(page);
    await page.reload();
    await row(page, n.parent).getByRole("button", { name: "Show subspaces" }).click();
    await row(page, n.design).getByRole("button", { name: n.design }).click();
    await row(page, n.mocks).getByRole("button", { name: n.mocks }).click();
    await expect(row(page, n.mocks)).toHaveClass(/selected/);

    await page.reload();
    await expect(row(page, n.design)).toHaveClass(/raised/);
    await expect(row(page, n.mocks)).toHaveClass(/selected/);

    // Browse to the top, then open Design and Mocks from the dock.
    await navigator(page).getByRole("button", { name: "Up", exact: true }).click();
    await navigator(page).getByRole("button", { name: "Up", exact: true }).click();
    await expect(navigator(page).getByRole("button", { name: "Up", exact: true })).toHaveCount(0);
    await page.locator(".ms-dock-open", { hasText: n.design }).click();
    await expect(row(page, n.design)).toHaveClass(/raised/);
    await expect(row(page, n.design)).toHaveClass(/selected/);
    await navigator(page).getByRole("button", { name: "Up", exact: true }).click();
    await page.locator(".ms-dock-open", { hasText: n.mocks }).click();
    await expect(row(page, n.design)).toHaveClass(/raised/);
    await expect(row(page, n.mocks)).toHaveClass(/selected/);
  });

  test("the edge drags wider and narrower, and the width is kept", async ({ page }) => {
    await page.reload();
    const panel = navigator(page);
    // By default 18 to 24 rem wide, as the window allows.
    const rem = await page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
    await expect
      .poll(async () => {
        const w = (await panel.boundingBox())?.width ?? 0;
        return w >= 18 * rem - 1 && w <= 24 * rem + 1;
      })
      .toBe(true);
    const edge = panel.locator(".ms-nav-grab");

    const dragTo = async (x: number) => {
      const box = await edge.boundingBox();
      if (!box) throw new Error("no edge");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
    };
    await dragTo(340);
    await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(340);
    await dragTo(300);
    await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(300);

    await page.reload();
    await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(300);
  });

  test("the edge keeps dragging after a drag past the minimum", async ({ page }) => {
    await page.reload();
    const panel = navigator(page);
    const edge = panel.locator(".ms-nav-grab");
    const dragTo = async (x: number) => {
      const box = await edge.boundingBox();
      if (!box) throw new Error("no edge");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, box.y + box.height / 2, { steps: 8 });
      await page.mouse.up();
    };
    await dragTo(5);
    await dragTo(340);
    await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(340);
    await dragTo(250);
    await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(250);
    await dragTo(300);
    await expect.poll(async () => Math.round((await panel.boundingBox())?.width ?? 0)).toBe(300);
  });

  test("drilling in from a scrolled list shows the raised root row", async ({ page }) => {
    const n = await tree(page);
    // Enough subspaces that the parent's list scrolls.
    for (let i = 0; i < 30; i++) await newSpace(page, `Filler ${i} ${n.parent}`, n.parentId);
    await page.reload();
    const list = navigator(page).locator(".ms-nav-list");
    await list.evaluate((e) => e.scrollTo(0, e.scrollHeight));
    await row(page, n.parent).first().getByRole("button", { name: "Show subspaces" }).click();
    await expect(navigator(page).locator(".ms-row.raised")).toBeInViewport();
  });

  test("the toggle closes and opens the navigator beside the space", async ({ page }) => {
    const n = await tree(page);
    await page.reload();
    await row(page, n.parent).getByRole("button", { name: n.parent }).click();
    await expect(page.getByRole("heading", { name: n.parent })).toBeVisible();

    await toggle(page).click();
    await expect(navigator(page)).toHaveCount(0);
    await expect(toggle(page)).toHaveAttribute("aria-pressed", "false");
    await expect(page.getByRole("heading", { name: n.parent })).toBeVisible();
    await toggle(page).click();
    await expect(navigator(page)).toBeVisible();
    await expect(page.getByRole("heading", { name: n.parent })).toBeVisible();
  });
});

test.describe("on a phone", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) > 700, "phone only");

  test("the navigator and the space each take the whole screen, and the toggle switches", async ({ page }) => {
    const n = await tree(page);
    await page.reload();
    // A fresh App opens Home; the toggle puts the navigator in its place.
    await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
    await toggle(page).click();
    const width = page.viewportSize()?.width;
    await expect.poll(async () => (await navigator(page).boundingBox())?.width).toBe(width);

    await row(page, n.parent).getByRole("button", { name: "Show subspaces" }).click();
    await row(page, n.server).getByRole("button", { name: n.server }).click();
    await expect(navigator(page)).toHaveCount(0);
    await expect(page.getByRole("heading", { name: n.server })).toBeVisible();

    await toggle(page).click();
    await expect(navigator(page)).toBeVisible();
    await expect(page.getByRole("heading", { name: n.server })).toBeHidden();
    // It's where it was left.
    await expect(row(page, n.parent)).toHaveClass(/raised/);

    await toggle(page).click();
    await expect(page.getByRole("heading", { name: n.server })).toBeVisible();
  });
});
