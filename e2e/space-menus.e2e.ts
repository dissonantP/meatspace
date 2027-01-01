import { expect, type Page, test } from "@playwright/test";

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const menu = (page: Page) => page.getByRole("menu", { name: "More" });

/** On a phone the navigator takes turns with the open space; show it. */
async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

async function makeSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  return ((await res.json()) as { id: string }).id;
}

test("a row's ⋯ New subspace makes a child, and the navigator shows the parent's children", async ({ page }, info) => {
  const parent = unique("Parent");
  const id = await makeSpace(page, parent);
  const sibling = unique("Sibling");
  await makeSpace(page, sibling, id);

  await page.goto("/");
  await showNavigator(page);
  const row = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name: parent, exact: true }) });
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  await expect(menu(page)).toBeVisible();
  if (info.project.name === "phone") {
    // A bottom sheet across the bottom of the screen.
    const m = await menu(page).boundingBox();
    const size = page.viewportSize();
    expect(m?.x).toBe(0);
    expect((m?.y ?? 0) + (m?.height ?? 0)).toBeCloseTo(size?.height ?? 0, 0);
  }
  await page.screenshot({ path: info.outputPath("row-menu.png") });
  await page.getByRole("menuitem", { name: "New subspace" }).click();

  const form = page.getByRole("dialog", { name: "New space" });
  await expect(form.getByRole("combobox", { name: "Parent" })).toHaveText(new RegExp(parent));
  const child = unique("Child");
  await form.getByRole("textbox", { name: "Name" }).fill(child);
  await form.getByRole("button", { name: "Create" }).click();
  await expect(form).toBeHidden();
  await expect(
    page.getByRole("region", { name: child, exact: true }).getByRole("heading", { name: child }),
  ).toBeVisible();

  await showNavigator(page);
  // Every tree starts closed (task 555).
  await navigator(page)
    .getByRole("button", { name: `Expand ${parent}` })
    .click();
  for (const name of [parent, sibling, child])
    await expect(navigator(page).getByRole("button", { name, exact: true })).toBeVisible();
});

test("the space title's ⋯ offers the same actions as a row's", async ({ page }, info) => {
  const parent = unique("Titled");
  const id = await makeSpace(page, parent);
  await page.goto(`/s/${id}`);
  const view = page.getByRole("region", { name: parent, exact: true });
  await expect(view.getByRole("heading", { name: parent })).toBeVisible();
  await view.getByRole("button", { name: "More" }).click();
  await expect(menu(page)).toBeVisible();
  const fromTitle = await menu(page).getByRole("menuitem").allTextContents();
  await page.screenshot({ path: info.outputPath("title-menu.png") });
  await page.keyboard.press("Escape");

  await showNavigator(page);
  const row = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name: parent, exact: true }) });
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  await expect(menu(page)).toBeVisible();
  expect(await menu(page).getByRole("menuitem").allTextContents()).toEqual(fromTitle);
  expect(fromTitle).toContain("New subspace");
});
