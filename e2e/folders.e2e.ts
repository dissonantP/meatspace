import { expect, type Page, test } from "@playwright/test";

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const sidebarToggle = (page: Page) => page.getByRole("button", { name: /^Toggle spaces sidebar/ });
const modeToggle = (page: Page) => navigator(page).getByRole("radiogroup", { name: "Navigator mode" });
const row = (page: Page, name: string) => navigator(page).locator(".ms-row", { hasText: name });
const opener = (page: Page, name: string) => row(page, name).getByRole("button", { name, exact: true });
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 700;

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Four levels below Home, one space at each; returns the deepest's id. */
async function chain(page: Page) {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const names = [`One ${stamp}`, `Two ${stamp}`, `Three ${stamp}`, `Four ${stamp}`];
  let parent: string | undefined;
  for (const name of names) parent = await newSpace(page, name, parent);
  return { names, deepest: parent as string };
}

/** On a phone the navigator shows once the open space is put away. */
async function showNavigator(page: Page) {
  const toggle = sidebarToggle(page);
  if (isPhone(page) && (await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(navigator(page)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("meatspace.navigatorExpanded"));
});

test("Folders mode expands four levels; mode and expansion survive opening a space and a reload", async ({ page }) => {
  const { names } = await chain(page);
  const [one, two, three, four] = names as [string, string, string, string];
  await page.reload();
  await showNavigator(page);
  await modeToggle(page).getByTitle("Folders", { exact: true }).click();
  await expect(modeToggle(page).getByRole("radio", { name: "Folders" })).toBeChecked();

  // Home starts expanded, the rest closed.
  await expect(row(page, one)).toBeVisible();
  await expect(row(page, two)).toHaveCount(0);
  for (const [name, below] of [
    [one, two],
    [two, three],
    [three, four],
  ] as const) {
    await row(page, name)
      .getByRole("button", { name: `Expand ${name}` })
      .click();
    await expect(row(page, below)).toBeVisible();
  }
  // Each level is indented one step further.
  const left = async (name: string) => (await opener(page, name).boundingBox())?.x ?? 0;
  expect(await left(two)).toBeGreaterThan(await left(one));
  expect(await left(four)).toBeGreaterThan(await left(three));
  await expect(row(page, four).getByRole("button", { name: /^(Expand|Collapse)/ })).toHaveCount(0);

  await opener(page, four).click();
  await expect(page.getByRole("heading", { name: four })).toBeVisible();
  await page.reload();
  await showNavigator(page);
  await expect(modeToggle(page).getByRole("radio", { name: "Folders" })).toBeChecked();
  await expect(row(page, four)).toBeVisible();
  await expect(row(page, four)).toHaveClass(/selected/);

  // Collapsing a level hides everything under it, and that's remembered too.
  await row(page, two)
    .getByRole("button", { name: `Collapse ${two}` })
    .click();
  await expect(row(page, three)).toHaveCount(0);
  await expect(row(page, four)).toHaveCount(0);
  await page.reload();
  await showNavigator(page);
  await expect(row(page, two)).toBeVisible();
  await expect(row(page, three)).toHaveCount(0);
});

test("in Folders mode the arrows move between rows, Right expands and Left collapses", async ({ page }) => {
  const { names } = await chain(page);
  const [one, two, three] = names as [string, string, string, string];
  await page.goto("/?mode=folders");
  await showNavigator(page);

  await opener(page, one).focus();
  await page.keyboard.press("ArrowRight");
  await expect(row(page, two)).toBeVisible();
  await expect(opener(page, one)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(opener(page, two)).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(row(page, three)).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await expect(opener(page, three)).toBeFocused();
  // Left on a closed space goes to its parent, and on an open one collapses it.
  await page.keyboard.press("ArrowLeft");
  await expect(opener(page, two)).toBeFocused();
  await page.keyboard.press("ArrowLeft");
  await expect(row(page, three)).toHaveCount(0);
  await page.keyboard.press("ArrowUp");
  await expect(opener(page, one)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: one })).toBeVisible();
});

test("opening a space from the search leaves the tree closed, its top ancestor marked", async ({ page }) => {
  const { names } = await chain(page);
  const four = names[3] as string;
  await page.goto("/?mode=folders");
  await showNavigator(page);
  await expect(row(page, four)).toHaveCount(0);
  await navigator(page).getByRole("combobox").fill(four);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: four })).toBeVisible();
  await showNavigator(page);
  // The tree is as it was left; the nearest ancestor that shows stands for the open space.
  await expect(row(page, names[0] as string)).toHaveClass(/selected/);
  await expect(row(page, four)).toHaveCount(0);
});

test("a first visit to a deep space leaves the tree closed, its top ancestor marked", async ({ page }) => {
  const { names, deepest } = await chain(page);
  await page.goto(`/s/${deepest}?mode=folders`);
  await showNavigator(page);
  await expect(row(page, names[0] as string)).toHaveClass(/selected/);
  await expect(row(page, names[1] as string)).toHaveCount(0);
});
