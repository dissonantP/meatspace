import { expect, type Page, test } from "@playwright/test";

/** Creates a space through the API and returns its id. */
async function newSpace(page: Page, title: string, parentId: string | null = null) {
  const res = await page.request.post("/api/spaces", { data: { name: title, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Top › Middle › Deep, with Deep's two children, the first of which has one of its own. */
async function tree(page: Page) {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const n = {
    top: `Top ${stamp}`,
    middle: `Middle ${stamp}`,
    deep: `Deep ${stamp}`,
    child: `Child ${stamp}`,
    leaf: `Leaf ${stamp}`,
    grandchild: `Grandchild ${stamp}`,
  };
  const top = await newSpace(page, n.top);
  const middle = await newSpace(page, n.middle, top);
  const deep = await newSpace(page, n.deep, middle);
  const child = await newSpace(page, n.child, deep);
  await newSpace(page, n.leaf, deep);
  await newSpace(page, n.grandchild, child);
  return { n, ids: { top, middle, deep } };
}

const space = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const crumbs = (page: Page) => page.getByRole("navigation", { name: "Parent spaces", exact: true });
const subspaces = (page: Page) => page.getByRole("tabpanel", { name: "Subspaces" });
/** Opens the subspace `name` from the Subspaces tab; it opens on its Chat tab, so this switches it to Subspaces. */
async function openSubspace(page: Page, name: string) {
  await subspaces(page).getByRole("button", { name }).click();
  await space(page, name)
    .getByRole("tablist", { name: "Space", exact: true })
    .getByRole("tab", { name: "Subspaces" })
    .click();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("meatspace.dock"));
});

test("a space three levels deep: its breadcrumb, title, tabs and subspaces", async ({ page, viewport }) => {
  const { n, ids } = await tree(page);
  await page.goto(`/s/${ids.deep}`);
  const view = space(page, n.deep);

  await expect(view.getByRole("heading", { name: n.deep })).toBeVisible();
  await expect(view.locator(".ms-space-titlebar").getByRole("img", { name: "idle" })).toBeVisible();
  // Chat is the first tab, open by default.
  await expect(view.getByRole("tab", { name: "Chat", selected: true })).toBeVisible();
  await view.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Subspaces" }).click();

  // Subspaces: the children with their counts; only one with subspaces shows a count.
  const child = subspaces(page).locator(".ms-row", { hasText: n.child });
  await expect(child.getByRole("img", { name: "idle" })).toBeVisible();
  await expect(child.getByTitle("1 subspace")).toHaveText("1");
  await expect(subspaces(page).locator(".ms-row", { hasText: n.leaf }).locator(".ms-subspaces-count")).toHaveCount(0);
  await expect(subspaces(page).getByText(n.grandchild)).toHaveCount(0);

  if ((viewport?.width ?? 0) <= 700) {
    await expect(crumbs(page)).toBeHidden();
  } else {
    // The ancestors only, Home first; each opens that space.
    await expect(crumbs(page).getByRole("link")).toHaveText(["Home", n.top, n.middle]);
    await crumbs(page).getByRole("link", { name: n.middle }).click();
    await expect(space(page, n.middle).getByRole("heading", { name: n.middle })).toBeVisible();
    await expect(crumbs(page).getByRole("link")).toHaveText(["Home", n.top]);
    await page.goBack();
  }

  await openSubspace(page, n.child);
  await expect(space(page, n.child).getByRole("heading", { name: n.child })).toBeVisible();
  await expect(subspaces(page).getByRole("button", { name: n.grandchild })).toBeVisible();
});

test("a top-level space's breadcrumb is Home, and a leaf says it has no subspaces", async ({ page, viewport }) => {
  const { n, ids } = await tree(page);
  await page.goto(`/s/${ids.top}/subspaces`);
  await expect(space(page, n.top).getByRole("heading", { name: n.top })).toBeVisible();
  if ((viewport?.width ?? 0) > 700) await expect(crumbs(page).getByRole("link")).toHaveText(["Home"]);
  await openSubspace(page, n.middle);
  await openSubspace(page, n.deep);
  await openSubspace(page, n.leaf);
  await expect(subspaces(page).getByText("No subspaces")).toBeVisible();
});

test("each ancestor in the breadcrumb opens that space, and a reload keeps the open space", async ({
  page,
  viewport,
}) => {
  test.skip((viewport?.width ?? 0) <= 700, "the phone hides the breadcrumb");
  const { n, ids } = await tree(page);
  for (const [name, id] of [
    [n.top, ids.top],
    [n.middle, ids.middle],
  ]) {
    await page.goto(`/s/${ids.deep}`);
    await expect(crumbs(page)).toHaveCSS(
      "height",
      await page.locator(".ms-space-titlebar").evaluate((el) => getComputedStyle(el).height),
    );
    await crumbs(page).getByRole("link", { name, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}(\\?|$)`));
    await expect(space(page, name).getByRole("heading", { name })).toBeVisible();
  }
  await page.reload();
  await expect(space(page, n.middle).getByRole("heading", { name: n.middle })).toBeVisible();
  await expect(crumbs(page).getByRole("link")).toHaveText(["Home", n.top]);
});

test("Enter on a subspace opens it, and a subspace added elsewhere shows up", async ({ page }) => {
  const { n, ids } = await tree(page);
  await page.goto(`/s/${ids.deep}/subspaces`);
  await subspaces(page).getByRole("button", { name: n.leaf }).focus();
  await page.keyboard.press("Enter");
  await expect(space(page, n.leaf).getByRole("heading", { name: n.leaf })).toBeVisible();
  await page.goBack();
  const late = `Late ${Date.now().toString(36)}`;
  await newSpace(page, late, ids.deep);
  await expect(subspaces(page).getByRole("button", { name: late })).toBeVisible();
});

test("a tab strip that overflows scrolls sideways and fades the side with more", async ({ page, isMobile }, info) => {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  const strip = page.getByRole("tablist", { name: "Space, narrow" });
  await strip.scrollIntoViewIfNeeded();
  await expect(strip).toHaveAttribute("data-hidden", "end");
  await expect(strip).not.toHaveCSS("mask-image", "none");
  if (isMobile) await strip.evaluate((el) => el.scrollBy(40, 0));
  else {
    await strip.hover();
    await page.mouse.wheel(0, 40);
  }
  await expect(strip).toHaveAttribute("data-hidden", "both");
  await strip.evaluate((el) => el.scrollTo(el.scrollWidth, 0));
  await expect(strip).toHaveAttribute("data-hidden", "start");
  // The space view's own strip fits beside the navigator on a laptop or wider and doesn't fade; a phone's
  // scrolls. A tablet's may do either, as the text size allows.
  await page.goto(`/s/${await newSpace(page, `Fits ${Date.now().toString(36)}`)}`);
  const tabs = page.getByRole("tablist", { name: "Space" });
  if (isMobile) await expect(tabs).toHaveAttribute("data-hidden", "end");
  else if (info.project.name !== "tablet") {
    // By the layout itself: data-hidden can read "none" on the first frame, before it's measured.
    await expect(tabs.getByRole("tab", { name: "Summary" })).toBeVisible();
    await page.evaluate(() => document.fonts.ready);
    expect(await tabs.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    await expect(tabs).toHaveAttribute("data-hidden", "none");
  }
});
