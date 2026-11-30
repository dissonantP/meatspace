import { existsSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

// QA for task 093's UI (and 091's Delete entry): deleting from navigator rows, deleting a space
// other than the open one, and the navigator moving to show the parent.

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const menu = (page: Page) => page.getByRole("menu", { name: "More" });
const confirm = (page: Page, name: string) => page.getByRole("dialog", { name: `Delete ${name}?` });
const row = (page: Page, name: string) =>
  navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
const view = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

async function makeSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

const exists = async (page: Page, id: string) => (await page.request.get(`/api/spaces/${id}`)).ok();

async function withFiles(page: Page, id: string) {
  await page.request.put(`/api/spaces/${id}/docs/plan`, { data: { text: "x" } });
  const space = await (await page.request.get(`/api/spaces/${id}`)).json();
  return space.settings.folder.path as string;
}

async function openRowMenu(page: Page, name: string) {
  await showNavigator(page);
  const r = row(page, name);
  await r.hover();
  await r.getByRole("button", { name: "More" }).click();
  await expect(menu(page)).toBeVisible();
}

const landedOn = (page: Page, name: string) => expect(view(page, name).getByRole("heading", { name })).toBeVisible();

/** The navigator is on `root` (its raised row), showing `shown` and not `gone`. */
async function expectNavigatorOn(page: Page, root: string, shown: string[], gone: string[] = []) {
  await showNavigator(page);
  await expect(row(page, root)).toHaveClass(/raised/);
  for (const name of shown) await expect(row(page, name)).toBeVisible();
  for (const name of gone) await expect(row(page, name)).toHaveCount(0);
}

test("deleting a sibling of the open space from its row: you land on the parent, the sibling stays", async ({
  page,
}, info) => {
  const parent = unique("Parent");
  const parentId = await makeSpace(page, parent);
  const open = unique("Open");
  const openId = await makeSpace(page, open, parentId);
  const other = unique("Other");
  const otherId = await makeSpace(page, other, parentId);

  await page.goto(`/s/${openId}`);
  await landedOn(page, open);
  await expectNavigatorOn(page, parent, [open, other]);
  await openRowMenu(page, other);
  await expect(menu(page).getByRole("menuitem", { name: "Delete" })).toBeVisible();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = confirm(page, other);
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeEnabled();
  await page.screenshot({ path: info.outputPath("row-confirm.png") });
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toBeHidden();

  await landedOn(page, parent);
  expect(await exists(page, otherId)).toBe(false);
  expect(await exists(page, openId)).toBe(true);
  await expectNavigatorOn(page, parent, [open], [other]);
  await page.screenshot({ path: info.outputPath("row-after.png") });

  await page.reload();
  await landedOn(page, parent);
  await expectNavigatorOn(page, parent, [open], [other]);
});

test("deleting the navigator's root from its row moves the navigator up to the parent", async ({ page }, info) => {
  const top = unique("Top");
  const topId = await makeSpace(page, top);
  const mid = unique("Mid");
  const midId = await makeSpace(page, mid, topId);
  const sib = unique("Sib");
  await makeSpace(page, sib, topId);
  const kid = unique("Kid");
  const kidId = await makeSpace(page, kid, midId);

  // Open the child, so the navigator is on Mid; then delete Mid from its raised row.
  await page.goto(`/s/${kidId}`);
  await landedOn(page, kid);
  await expectNavigatorOn(page, mid, [kid]);
  await openRowMenu(page, mid);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = confirm(page, mid);
  await expect(dialog.getByText("Its subspace goes with it.")).toBeVisible();
  await page.screenshot({ path: info.outputPath("root-confirm.png") });
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toBeHidden();

  await landedOn(page, top);
  expect(await exists(page, midId)).toBe(false);
  expect(await exists(page, kidId)).toBe(false);
  await expectNavigatorOn(page, top, [sib], [mid, kid]);
  await page.screenshot({ path: info.outputPath("root-after.png") });

  await page.reload();
  await landedOn(page, top);
  await expectNavigatorOn(page, top, [sib], [mid, kid]);
});

test("deleting the open space from the title, with the navigator elsewhere, moves it to show the parent", async ({
  page,
}, info) => {
  const top = unique("Top");
  const topId = await makeSpace(page, top);
  const mid = unique("Mid");
  const midId = await makeSpace(page, mid, topId);
  const leaf = unique("Leaf");
  const leafId = await makeSpace(page, leaf, midId);

  // The navigator sits on Home while Leaf (two levels down) is open.
  await page.goto(`/s/${leafId}?root=home`);
  await landedOn(page, leaf);
  await showNavigator(page);
  const up = navigator(page).getByRole("button", { name: "Up", exact: true });
  while (await up.count()) await up.click();
  await expect(row(page, "Home")).toHaveClass(/raised/);
  // On a phone the navigator and the open space take turns; go back to the space.
  if (info.project.name === "phone") await page.getByRole("button", { name: "Toggle spaces sidebar" }).click();

  await view(page, leaf).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await confirm(page, leaf).getByRole("button", { name: "Delete" }).click();
  await expect(confirm(page, leaf)).toBeHidden();

  await landedOn(page, mid);
  expect(await exists(page, leafId)).toBe(false);
  // The navigator moved off Home to show Mid.
  await showNavigator(page);
  await expect(row(page, "Home")).toHaveCount(0);
  await expect(row(page, mid)).toBeVisible();
  await expect(row(page, leaf)).toHaveCount(0);
});

test("deleting an ancestor of the open space from its row, ticking files: all of it goes", async ({ page }) => {
  const top = unique("Top");
  const topId = await makeSpace(page, top);
  const kids = [await makeSpace(page, unique("Kid"), topId), await makeSpace(page, unique("Kid"), topId)];
  const folders = [await withFiles(page, topId), await withFiles(page, kids[1])];
  for (const f of folders) expect(existsSync(f)).toBe(true);

  await page.goto(`/s/${kids[0]}`);
  await openRowMenu(page, top);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = confirm(page, top);
  await expect(dialog.getByText("Its 2 subspaces go with it.")).toBeVisible();
  await dialog.getByRole("switch", { name: "Also delete its files" }).check();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toBeHidden();

  await landedOn(page, "Home");
  for (const id of [topId, ...kids]) expect(await exists(page, id)).toBe(false);
  for (const f of folders) expect(existsSync(f)).toBe(false);
  await expectNavigatorOn(page, "Home", [], [top]);
});

test("the files switch shows only when there are files, on a row too", async ({ page }) => {
  const parent = unique("Parent");
  const parentId = await makeSpace(page, parent);
  const bare = unique("Bare");
  const bareId = await makeSpace(page, bare, parentId);
  const filed = unique("Filed");
  const filedId = await makeSpace(page, filed, parentId);
  const folder = await withFiles(page, filedId);

  // Opening a leaf puts the navigator on its parent.
  await page.goto(`/s/${bareId}`);
  await openRowMenu(page, bare);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(confirm(page, bare).getByRole("button", { name: "Delete" })).toBeEnabled();
  await expect(confirm(page, bare).getByRole("switch")).toHaveCount(0);
  await expect(confirm(page, bare).getByText(/subspace/)).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(confirm(page, bare)).toBeHidden();

  await openRowMenu(page, filed);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(confirm(page, filed).getByRole("switch", { name: "Also delete its files" })).not.toBeChecked();
  await confirm(page, filed).getByRole("button", { name: "Delete" }).click();
  await expect(confirm(page, filed)).toBeHidden();
  expect(await exists(page, filedId)).toBe(false);
  expect(existsSync(folder)).toBe(true);
});

test("Esc cancels the confirm and nothing is deleted", async ({ page }) => {
  const name = unique("Kept");
  const id = await makeSpace(page, name);
  await page.goto(`/s/${id}`);
  await view(page, name).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(confirm(page, name)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(confirm(page, name)).toBeHidden();
  expect(await exists(page, id)).toBe(true);
  await landedOn(page, name);
});

test("a row's and the title's menus offer New subspace, Settings, Move to… and Delete; Home's row has neither Move nor Delete", async ({
  page,
}) => {
  const name = unique("Spaced");
  const id = await makeSpace(page, name);
  await page.goto(`/s/${id}`);
  await view(page, name).getByRole("button", { name: "More" }).click();
  await expect(menu(page).getByRole("menuitem")).toHaveText([
    "New subspace",
    "Rename",
    "Settings",
    "Move to…",
    "Delete",
  ]);
  await page.keyboard.press("Escape");
  await openRowMenu(page, name);
  await expect(menu(page).getByRole("menuitem")).toHaveText([
    "New subspace",
    "Rename",
    "Settings",
    "Move to…",
    "Delete",
  ]);
  await page.keyboard.press("Escape");

  await page.goto("/s/home");
  await showNavigator(page);
  const up = navigator(page).getByRole("button", { name: "Up", exact: true });
  while (await up.count()) await up.click();
  await openRowMenu(page, "Home");
  await expect(menu(page).getByRole("menuitem", { name: "New subspace" })).toBeVisible();
  await expect(menu(page).getByRole("menuitem", { name: /^(Move to…|Delete)$/ })).toHaveCount(0);
});
