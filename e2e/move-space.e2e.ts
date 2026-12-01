import { expect, type Page, test } from "@playwright/test";

type Tree = { id: string; name: string; settings: Record<string, unknown>; children: Tree[] };

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const picker = (page: Page, name: string) => page.getByRole("dialog", { name: `Move ${name}` });
const pickRow = (page: Page, moved: string, name: string) =>
  picker(page, moved).getByRole("button", { name, exact: true });
const all = (t: Tree): Tree[] => [t, ...t.children.flatMap(all)];

async function makeSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
async function spaceOf(page: Page, id: string) {
  const tree = (await (await page.request.get("/api/spaces")).json()) as Tree;
  const parent = all(tree).find((s) => s.children.some((c) => c.id === id));
  return { space: all(tree).find((s) => s.id === id), parent: parent?.id };
}

/** On a phone the navigator takes turns with the open space; show it. */
async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

/** Two branches under one top space: the moved space (with a child) under one, its cousin's parent the other. */
async function cousins(page: Page) {
  const n = {
    top: unique("Top"),
    aunt: unique("Aunt"),
    cousin: unique("Cousin"),
    mom: unique("Mom"),
    moved: unique("Moved"),
    kid: unique("Kid"),
  };
  const top = await makeSpace(page, n.top);
  const aunt = await makeSpace(page, n.aunt, top);
  const cousin = await makeSpace(page, n.cousin, aunt);
  const mom = await makeSpace(page, n.mom, top);
  const moved = await makeSpace(page, n.moved, mom);
  await makeSpace(page, n.kid, moved);
  return { n, ids: { top, aunt, cousin, mom, moved } };
}

/** Expands `name`'s navigator row unless it already is. */
async function expandRow(page: Page, name: string) {
  const row = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  await expect(row).toBeVisible();
  const chevron = row.getByRole("button", { name: `Expand ${name}` });
  if (await chevron.count()) await chevron.click();
}

test("Move puts a space under a cousin: the navigator and breadcrumb show it there, its folder is unchanged", async ({
  page,
}, info) => {
  const { n, ids } = await cousins(page);
  const before = await spaceOf(page, ids.moved);
  await page.goto(`/s/${ids.moved}`);
  const view = page.getByRole("region", { name: n.moved, exact: true });
  await view.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();

  // The space, its child and its current parent can't be picked; the rest can.
  await expect(picker(page, n.moved)).toBeVisible();
  for (const name of [n.moved, n.kid, n.mom]) await expect(pickRow(page, n.moved, name)).toBeDisabled();
  await expect(picker(page, n.moved).getByText("current parent")).toBeVisible();
  for (const name of ["Home", n.top, n.aunt, n.cousin]) await expect(pickRow(page, n.moved, name)).toBeEnabled();
  const move = picker(page, n.moved).getByRole("button", { name: "Move", exact: true });
  await expect(move).toBeDisabled();

  await pickRow(page, n.moved, n.cousin).click();
  await page.screenshot({ path: info.outputPath("move-picker.png") });
  await picker(page, n.moved)
    .getByRole("button", { name: `Move into ${n.cousin}` })
    .click();
  await expect(picker(page, n.moved)).toBeHidden();

  const after = await spaceOf(page, ids.moved);
  expect(after.parent).toBe(ids.cousin);
  expect(after.space?.settings).toEqual(before.space?.settings);
  // The phone hides the breadcrumb.
  if (info.project.name !== "phone")
    await expect(view.getByRole("navigation", { name: "Parent spaces" })).toHaveText(
      new RegExp(`${n.top}.*${n.aunt}.*${n.cousin}`),
    );
  await showNavigator(page);
  await expandRow(page, n.cousin);
  await expect(navigator(page).getByRole("button", { name: n.moved, exact: true })).toBeVisible();
});

test("from a navigator row, with the keyboard; Cancel moves nothing", async ({ page }) => {
  const { n, ids } = await cousins(page);
  await page.goto(`/s/${ids.mom}`);
  await showNavigator(page);
  await expandRow(page, n.mom);
  const row = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name: n.moved, exact: true }) });
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await pickRow(page, n.moved, n.aunt).click();
  await picker(page, n.moved).getByRole("button", { name: "Cancel" }).click();
  await expect(picker(page, n.moved)).toBeHidden();
  expect((await spaceOf(page, ids.moved)).parent).toBe(ids.mom);

  // Under Home, picked and confirmed from the keyboard.
  await showNavigator(page);
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await pickRow(page, n.moved, "Home").focus();
  await page.keyboard.press("Enter");
  await expect(picker(page, n.moved).getByRole("button", { name: "Move into Home" })).toBeEnabled();
  await picker(page, n.moved).getByRole("button", { name: "Move into Home" }).press("Enter");
  await expect(picker(page, n.moved)).toBeHidden();
  expect((await spaceOf(page, ids.moved)).parent).toBe("home");
});
