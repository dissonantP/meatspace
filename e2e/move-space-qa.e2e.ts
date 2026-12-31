import { expect, type Page, test } from "@playwright/test";

// QA for task 092: the Move to… picker. Moving a space under a cousin from the space title, what the
// picker lists and refuses, the move surviving a reload, and moves the server refuses.

type Tree = { id: string; name: string; settings: { folder?: { path?: string } }; children: Tree[] };

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const view = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const picker = (page: Page, name: string) => page.getByRole("dialog", { name: `Move ${name}` });
const pickRow = (page: Page, moved: string, name: string) =>
  picker(page, moved).getByRole("button", { name, exact: true });
const navRow = (page: Page, name: string) =>
  navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
const all = (t: Tree): Tree[] => [t, ...t.children.flatMap(all)];

async function makeSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
async function tree(page: Page) {
  return (await (await page.request.get("/api/spaces")).json()) as Tree;
}
async function parentOf(page: Page, id: string) {
  return all(await tree(page)).find((s) => s.children.some((c) => c.id === id))?.id;
}

async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

/** Expands `name`'s navigator row unless it already is. */
async function expandRow(page: Page, name: string) {
  const chevron = navRow(page, name).getByRole("button", { name: `Expand ${name}` });
  await expect(navRow(page, name)).toBeVisible();
  if (await chevron.count()) await chevron.click();
}

async function openTitleMove(page: Page, name: string) {
  await view(page, name).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await expect(picker(page, name)).toBeVisible();
}

/** Top > Aunt > Cousin, and Top > Mom > Moved > Kid > Grandkid. */
async function family(page: Page) {
  const n = {
    top: unique("Top"),
    aunt: unique("Aunt"),
    cousin: unique("Cousin"),
    mom: unique("Mom"),
    moved: unique("Moved"),
    kid: unique("Kid"),
    grandkid: unique("Grandkid"),
  };
  const top = await makeSpace(page, n.top);
  const aunt = await makeSpace(page, n.aunt, top);
  const cousin = await makeSpace(page, n.cousin, aunt);
  const mom = await makeSpace(page, n.mom, top);
  const moved = await makeSpace(page, n.moved, mom);
  const kid = await makeSpace(page, n.kid, moved);
  const grandkid = await makeSpace(page, n.grandkid, kid);
  return { n, ids: { top, aunt, cousin, mom, moved, kid, grandkid } };
}

test("moving a space under a cousin from its title: every space listed, its subtree refused, folder kept, survives reload", async ({
  page,
}, info) => {
  const { n, ids } = await family(page);
  // Give the moved space a real folder, so there's a path to compare.
  expect((await page.request.put(`/api/spaces/${ids.moved}/docs/plan`, { data: { text: "x" } })).ok()).toBe(true);
  const folderBefore = all(await tree(page)).find((s) => s.id === ids.moved)?.settings.folder?.path;
  expect(folderBefore).toBeTruthy();

  await page.goto(`/s/${ids.moved}`);
  await openTitleMove(page, n.moved);
  const dialog = picker(page, n.moved);

  // Only the way to the space is open; the rest opens by its arrows.
  for (const name of [n.aunt, n.moved, n.kid]) await dialog.getByRole("button", { name: `Expand ${name}` }).click();
  // Every space is a row in the picker. Only this test's own, since other tests make spaces meanwhile
  // that a picker opened before them doesn't list.
  for (const name of ["local", ...Object.values(n)])
    await expect(dialog.getByRole("button", { name, exact: true }).first()).toBeAttached();

  // The space, its whole subtree and its current parent are dimmed and can't be picked.
  for (const name of [n.moved, n.kid, n.grandkid, n.mom]) {
    await expect(pickRow(page, n.moved, name)).toBeDisabled();
    const row = dialog.locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
    expect(Number(await row.evaluate((e) => getComputedStyle(e).opacity))).toBeLessThan(1);
  }
  for (const name of ["local", n.top, n.aunt, n.cousin]) {
    await expect(pickRow(page, n.moved, name)).toBeEnabled();
    const row = dialog.locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
    expect(Number(await row.evaluate((e) => getComputedStyle(e).opacity))).toBe(1);
  }
  // Forcing a click on a dimmed row picks nothing.
  await pickRow(page, n.moved, n.kid).click({ force: true });
  await expect(dialog.getByRole("button", { name: "Move", exact: true })).toBeDisabled();

  // The dialog fits the screen.
  const box = await dialog.boundingBox();
  const vp = page.viewportSize();
  expect(box && vp && box.x >= 0 && box.x + box.width <= vp.width + 0.5).toBe(true);

  // Picking another row moves the selection to it.
  await pickRow(page, n.moved, n.aunt).click();
  await expect(dialog.getByRole("button", { name: `Move into ${n.aunt}` })).toBeVisible();
  await pickRow(page, n.moved, n.cousin).scrollIntoViewIfNeeded();
  await pickRow(page, n.moved, n.cousin).click();
  await page.screenshot({ path: info.outputPath(`picker-${info.project.name}.png`) });
  await dialog.getByRole("button", { name: `Move into ${n.cousin}` }).click();
  await expect(dialog).toBeHidden();

  // Where it is now, in the API, breadcrumb and navigator, with its subtree and folder intact.
  const check = async () => {
    expect(await parentOf(page, ids.moved)).toBe(ids.cousin);
    expect(await parentOf(page, ids.kid)).toBe(ids.moved);
    expect(await parentOf(page, ids.grandkid)).toBe(ids.kid);
    const moved = all(await tree(page)).find((s) => s.id === ids.moved);
    expect(moved?.settings.folder?.path).toBe(folderBefore);
    expect(await (await page.request.get(`/api/spaces/${ids.moved}/docs`)).json()).toEqual(["plan"]);
    if (info.project.name !== "phone")
      await expect(view(page, n.moved).getByRole("navigation", { name: "Parent spaces" })).toHaveText(
        new RegExp(`${n.top}.*${n.aunt}.*${n.cousin}`),
      );
    await expect(view(page, n.moved).getByRole("heading", { name: n.moved })).toBeVisible();
  };
  await check();
  await showNavigator(page);
  // The tree stays as it's collapsed: the path to the space is opened by hand.
  for (const name of [n.top, n.aunt, n.cousin]) await expandRow(page, name);
  await expect(navRow(page, n.moved)).toHaveCount(1);
  await page.screenshot({ path: info.outputPath(`after-${info.project.name}.png`) });

  await page.reload();
  await check();

  // Reopening the picker: the new parent is now the one refused, the old one can be picked.
  await openTitleMove(page, n.moved);
  await expect(pickRow(page, n.moved, n.cousin)).toBeDisabled();
  await expect(pickRow(page, n.moved, n.mom)).toBeEnabled();
  await page.keyboard.press("Escape");
  await expect(picker(page, n.moved)).toBeHidden();
  expect(await parentOf(page, ids.moved)).toBe(ids.cousin);
});

test("Home has no Move to…, in its title or its navigator row", async ({ page }) => {
  await page.goto("/s/home");
  await view(page, "local").getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menu", { name: "More" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Move to…" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await showNavigator(page);
  const home = navRow(page, "local");
  await home.hover();
  await home.getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menuitem", { name: "New subspace" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "Move to…" })).toHaveCount(0);
});

test("moving a space that isn't the open one, from its row: the open space stays open", async ({ page }) => {
  const { n, ids } = await family(page);
  await page.goto(`/s/${ids.mom}`);
  await showNavigator(page);
  for (const name of [n.top, n.mom]) await expandRow(page, name);
  const row = navRow(page, n.moved);
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  for (const name of [n.aunt, n.moved, n.kid])
    await picker(page, n.moved)
      .getByRole("button", { name: `Expand ${name}` })
      .click();
  for (const name of [n.moved, n.kid, n.grandkid, n.mom]) await expect(pickRow(page, n.moved, name)).toBeDisabled();
  await pickRow(page, n.moved, n.cousin).click();
  await picker(page, n.moved)
    .getByRole("button", { name: `Move into ${n.cousin}` })
    .click();
  await expect(picker(page, n.moved)).toBeHidden();
  expect(await parentOf(page, ids.moved)).toBe(ids.cousin);
  expect(await parentOf(page, ids.kid)).toBe(ids.moved);
  // The open space is still Mom (on a phone the navigator is showing instead of it).
  await expect(page).toHaveURL(new RegExp(`/s/${ids.mom}(\\?|$)`));
  await showNavigator(page);
  for (const name of [n.aunt, n.cousin]) await expandRow(page, name);
  await expect(navRow(page, n.moved)).toBeVisible();
});

test("the server refuses moving a space under its own subtree, or Home at all", async ({ page }) => {
  const { ids } = await family(page);
  for (const to of [ids.moved, ids.kid, ids.grandkid]) {
    const res = await page.request.post(`/api/spaces/${ids.moved}/move`, { data: { parentId: to } });
    expect(res.status()).toBeGreaterThanOrEqual(400);
    expect(res.status()).toBeLessThan(500);
  }
  const home = await page.request.post("/api/spaces/home/move", { data: { parentId: ids.top } });
  expect(home.status()).toBeGreaterThanOrEqual(400);
  expect(home.status()).toBeLessThan(500);
  const nowhere = await page.request.post(`/api/spaces/${ids.moved}/move`, { data: { parentId: "nope" } });
  expect(nowhere.status()).toBeGreaterThanOrEqual(400);
  expect(nowhere.status()).toBeLessThan(500);
  expect(await parentOf(page, ids.moved)).toBe(ids.mom);
});
