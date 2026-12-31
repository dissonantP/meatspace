import { existsSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const menu = (page: Page) => page.getByRole("menu", { name: "More" });
const confirm = (page: Page, name: string) => page.getByRole("dialog", { name: `Delete ${name}?` });

async function makeSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  return ((await res.json()) as { id: string }).id;
}

/** Gives the space a file in the folder Meatspace makes for it, and returns that folder. */
async function withFiles(page: Page, id: string) {
  await page.request.put(`/api/spaces/${id}/docs/plan`, { data: { text: "x" } });
  const space = await (await page.request.get(`/api/spaces/${id}`)).json();
  const path = space.settings.folder.path as string;
  expect(existsSync(path)).toBe(true);
  return path;
}

const exists = async (page: Page, id: string) => (await page.request.get(`/api/spaces/${id}`)).ok();

/** Opens the space and its title's ⋯ menu. */
async function openMenu(page: Page, id: string, name: string) {
  await page.goto(`/s/${id}`);
  const view = page.getByRole("region", { name, exact: true });
  await expect(view.getByRole("heading", { name })).toBeVisible();
  await view.getByRole("button", { name: "More" }).click();
  await expect(menu(page)).toBeVisible();
}

/** The open space's title, once you've landed there. */
const landedOn = (page: Page, name: string) =>
  expect(page.getByRole("region", { name, exact: true }).getByRole("heading", { name })).toBeVisible();

test("a space with no folder yet: no files option, and you land on its parent", async ({ page }, info) => {
  const parent = unique("Parent");
  const parentId = await makeSpace(page, parent);
  const name = unique("Bare");
  const id = await makeSpace(page, name, parentId);

  await openMenu(page, id, name);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = confirm(page, name);
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeEnabled();
  await expect(dialog.getByRole("switch")).toHaveCount(0);
  await expect(dialog.getByText(/subspace/)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("confirm-bare.png") });
  await dialog.getByRole("button", { name: "Delete" }).click();

  await expect(dialog).toBeHidden();
  await landedOn(page, parent);
  expect(await exists(page, id)).toBe(false);
});

test("Cancel deletes nothing", async ({ page }) => {
  const name = unique("Kept");
  const id = await makeSpace(page, name);
  await openMenu(page, id, name);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await confirm(page, name).getByRole("button", { name: "Cancel" }).click();
  await expect(confirm(page, name)).toBeHidden();
  expect(await exists(page, id)).toBe(true);
});

test("files stay on disk unless the box is ticked", async ({ page }) => {
  const name = unique("Filed");
  const id = await makeSpace(page, name);
  const folder = await withFiles(page, id);

  await openMenu(page, id, name);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = confirm(page, name);
  await expect(dialog.getByRole("switch", { name: "Also delete its files" })).not.toBeChecked();
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect(dialog).toBeHidden();
  await landedOn(page, "local");
  expect(await exists(page, id)).toBe(false);
  expect(existsSync(folder)).toBe(true);
});

test("with two subspaces, ticked: the confirm names them, and all of it goes", async ({ page }, info) => {
  const parent = unique("Parent");
  const parentId = await makeSpace(page, parent);
  const name = unique("Branch");
  const id = await makeSpace(page, name, parentId);
  const kids = [await makeSpace(page, unique("Kid"), id), await makeSpace(page, unique("Kid"), id)];
  const folders = [await withFiles(page, id), await withFiles(page, kids[0])];

  await openMenu(page, id, name);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = confirm(page, name);
  await expect(dialog.getByText("Its 2 subspaces go with it:")).toBeVisible();
  await dialog.getByRole("switch", { name: "Also delete its files" }).check();
  await page.screenshot({ path: info.outputPath("confirm-branch.png") });
  await dialog.getByRole("button", { name: "Delete" }).click();

  await expect(dialog).toBeHidden();
  await landedOn(page, parent);
  for (const k of [id, ...kids]) expect(await exists(page, k)).toBe(false);
  for (const f of folders) expect(existsSync(f)).toBe(false);
});

test("Home's menu has no Delete", async ({ page }) => {
  await openMenu(page, "home", "local");
  await expect(menu(page).getByRole("menuitem", { name: "New subspace" })).toBeVisible();
  await expect(menu(page).getByRole("menuitem", { name: "Delete" })).toHaveCount(0);
});

test("the confirm names the subspaces, with the machine of those on another; many start closed", async ({
  page,
}, info) => {
  const name = unique("Trunk");
  const id = await makeSpace(page, name);
  await makeSpace(page, "Orders", id);
  const away = await page.request.post("/api/spaces", {
    data: {
      name: "Till on the other machine",
      parentId: id,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(away.ok()).toBe(true);

  await openMenu(page, id, name);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = confirm(page, name);
  await expect(dialog.getByRole("listitem")).toHaveText(["Orders", `Till on the other machine on ${FAKE_HOST}`]);
  await page.screenshot({ path: info.outputPath("confirm-names.png") });
  await dialog.getByRole("button", { name: "Cancel" }).click();

  for (let i = 1; i <= 6; i++) await makeSpace(page, `Returns ${i}`, id);
  await openMenu(page, id, name);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const summary = dialog.getByText(`Its 8 subspaces go with it, 1 on ${FAKE_HOST}`);
  await expect(summary).toBeVisible();
  await expect(dialog.getByText("Orders")).toBeHidden();
  await page.screenshot({ path: info.outputPath("confirm-many-closed.png") });
  await summary.click();
  await expect(dialog.getByRole("listitem")).toHaveCount(8);
  await page.screenshot({ path: info.outputPath("confirm-many-open.png") });
});
