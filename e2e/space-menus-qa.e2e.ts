import { expect, type Page, test } from "@playwright/test";

// QA for task 091: the ⋯ menus on navigator rows and the space title.

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const menu = (page: Page) => page.getByRole("menu", { name: "More" });
const form = (page: Page) => page.getByRole("dialog", { name: "New space" });
const row = (page: Page, name: string) =>
  navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
const view = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

/** On a phone the navigator takes turns with the open space; show it. */
async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

async function makeSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

type Node = { id: string; name: string; children: Node[] };
async function findSpace(page: Page, name: string) {
  const walk = (n: Node): Node | undefined => (n.name === name ? n : n.children.map(walk).find(Boolean));
  return walk(await (await page.request.get("/api/spaces")).json());
}

async function openRowMenu(page: Page, name: string) {
  await showNavigator(page);
  const r = row(page, name);
  await r.hover();
  await r.getByRole("button", { name: "More" }).click();
  await expect(menu(page)).toBeVisible();
}

async function createIn(page: Page, parent: string) {
  await page.getByRole("menuitem", { name: "New subspace" }).click();
  await expect(form(page).getByRole("combobox", { name: "Parent" })).toHaveText(new RegExp(parent));
  const child = unique("Child");
  await form(page).getByRole("textbox", { name: "Name" }).fill(child);
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(form(page)).toBeHidden();
  await expect(view(page, child).getByRole("heading", { name: child })).toBeVisible();
  return child;
}

/** The navigator shows `root` expanded, with these spaces under it. */
async function expectNavigatorOn(page: Page, root: string, children: string[]) {
  await showNavigator(page);
  await expect(row(page, root)).toBeVisible();
  await expect(row(page, root).getByRole("button", { name: `Collapse ${root}` })).toBeVisible();
  for (const name of children) await expect(row(page, name)).toBeVisible();
}

/** Expands `name`'s row, so its subspaces show. */
const expand = (page: Page, name: string) =>
  row(page, name)
    .getByRole("button", { name: `Expand ${name}` })
    .click();

test("New subspace from a nested row lists it under that row's space, and its expanding survives a reload", async ({
  page,
}) => {
  const top = unique("Top");
  const topId = await makeSpace(page, top);
  const mid = unique("Mid");
  const midId = await makeSpace(page, mid, topId);
  const leaf = unique("Leaf");
  await makeSpace(page, leaf, midId);

  await page.goto("/");
  await showNavigator(page);
  await expand(page, top);
  await expectNavigatorOn(page, top, [mid]);
  await openRowMenu(page, mid);
  const child = await createIn(page, mid);
  expect((await findSpace(page, child))?.id).toBeTruthy();
  expect((await findSpace(page, mid))?.children.map((c) => c.name)).toEqual(expect.arrayContaining([leaf, child]));

  // Creating doesn't expand the tree (task 353); the new child is under its parent's caret.
  await showNavigator(page);
  await expect(row(page, child)).toHaveCount(0);
  await expand(page, mid);
  await expectNavigatorOn(page, mid, [leaf, child]);
  await expect(row(page, child)).toHaveClass(/selected/);

  await page.reload();
  await expect(view(page, child).getByRole("heading", { name: child })).toBeVisible();
  await expectNavigatorOn(page, mid, [leaf, child]);
});

test("New subspace on a leaf row: the leaf gets a caret with its first child under it", async ({ page }) => {
  const top = unique("Top");
  const topId = await makeSpace(page, top);
  const leaf = unique("Leaf");
  await makeSpace(page, leaf, topId);

  await page.goto("/");
  await showNavigator(page);
  await expand(page, top);
  await openRowMenu(page, leaf);
  const child = await createIn(page, leaf);
  await showNavigator(page);
  await expand(page, leaf);
  await expectNavigatorOn(page, leaf, [child]);
});

test("the title's ⋯ New subspace presets that space and lists the new one under it", async ({ page }, info) => {
  const top = unique("Top");
  const topId = await makeSpace(page, top);
  const mid = unique("Mid");
  const midId = await makeSpace(page, mid, topId);

  await page.goto(`/s/${midId}`);
  await view(page, mid).getByRole("button", { name: "More" }).click();
  await expect(menu(page)).toBeVisible();
  if (info.project.name === "phone") {
    const m = await menu(page).boundingBox();
    const size = page.viewportSize();
    expect(m?.x).toBe(0);
    expect(m?.width).toBeCloseTo(size?.width ?? 0, 0);
    expect((m?.y ?? 0) + (m?.height ?? 0)).toBeCloseTo(size?.height ?? 0, 0);
  }
  await page.screenshot({ path: info.outputPath("title-menu.png") });
  const child = await createIn(page, mid);
  await showNavigator(page);
  await expand(page, top);
  await expand(page, mid);
  await expectNavigatorOn(page, mid, [child]);
});

test("the title's and a row's ⋯ list the same items, for nested spaces and Home", async ({ page }) => {
  const top = unique("Top");
  const topId = await makeSpace(page, top);
  const mid = unique("Mid");
  const midId = await makeSpace(page, mid, topId);

  for (const [id, name] of [
    [midId, mid],
    ["home", "local"],
  ]) {
    await page.goto(`/s/${id}`);
    await view(page, name).getByRole("button", { name: "More" }).click();
    await expect(menu(page)).toBeVisible();
    const fromTitle = await menu(page).getByRole("menuitem").allTextContents();
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeHidden();
    await showNavigator(page);
    // A subspace's row is behind its parent's caret, once opened.
    const closed = row(page, top).getByRole("button", { name: `Expand ${top}` });
    if (name === mid && (await closed.count())) await closed.click();
    await openRowMenu(page, name);
    expect(await menu(page).getByRole("menuitem").allTextContents()).toEqual(fromTitle);
    expect(fromTitle).toContain("New subspace");
    await page.keyboard.press("Escape");
  }
});

test("Home's row ⋯ New subspace presets Home and lists the new space under it", async ({ page }) => {
  await page.goto("/s/home");
  await openRowMenu(page, "local");
  const child = await createIn(page, "local");
  await expectNavigatorOn(page, "local", [child]);
  const tree = (await (await page.request.get("/api/spaces")).json()) as Node;
  expect(tree.children.map((c) => c.name)).toContain(child);
});

test("cancelling the form from the menu makes nothing", async ({ page }) => {
  const top = unique("Top");
  const topId = await makeSpace(page, top);
  await page.goto(`/s/${topId}`);
  await openRowMenu(page, top);
  await page.getByRole("menuitem", { name: "New subspace" }).click();
  await form(page).getByRole("textbox", { name: "Name" }).fill("never made");
  await form(page).getByRole("button", { name: "Cancel" }).click();
  await expect(form(page)).toBeHidden();
  expect((await findSpace(page, top))?.children).toEqual([]);
  expect(await findSpace(page, "never made")).toBeUndefined();
});

test("the row's ⋯ works from the keyboard and gives focus back on Esc", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) <= 700, "keyboard flow on a wider screen");
  const top = unique("Top");
  const topId = await makeSpace(page, top);
  await page.goto(`/s/${topId}`);
  const more = row(page, top).getByRole("button", { name: "More" });
  await more.focus();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "New subspace" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(more).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem", { name: "New subspace" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(form(page).getByRole("combobox", { name: "Parent" })).toHaveText(new RegExp(top));
});
