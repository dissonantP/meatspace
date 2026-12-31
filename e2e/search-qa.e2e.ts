import { expect, type Page, test } from "@playwright/test";

/** Creates a space through the API and returns its id. */
async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Two unrelated branches, one three levels deep, with names unique to this run. */
async function twoBranches(page: Page) {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const n = {
    stamp,
    alpha: `Alpha ${stamp}`,
    inner: `Inner ${stamp}`,
    deep: `DeepLeaf ${stamp}`,
    beta: `Beta ${stamp}`,
    other: `OtherLeaf ${stamp}`,
  };
  const alpha = await newSpace(page, n.alpha);
  const inner = await newSpace(page, n.inner, alpha);
  const deep = await newSpace(page, n.deep, inner);
  const beta = await newSpace(page, n.beta);
  await newSpace(page, n.other, beta);
  return { ...n, ids: { alpha, inner, deep, beta } };
}

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const field = (page: Page) => page.getByRole("combobox", { name: "Jump to space" });
const options = (page: Page) => page.getByRole("listbox", { name: "Matching spaces" }).getByRole("option");
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 700;
/** On a phone the navigator takes turns with the open space (Home when fresh); show it. */
async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(navigator(page).getByRole("button", { name: "local", exact: true })).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("meatspace.navigatorOpen"));
});

test("search matches spaces outside the navigator's current root, ignoring case", async ({ page }) => {
  const n = await twoBranches(page);
  // Open the deep space, so the navigator sits inside the Alpha branch.
  await page.goto(`/s/${n.ids.deep}`);
  await expect(page.getByRole("heading", { name: n.deep })).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(navigator(page)).toBeVisible();
  await expect(field(page)).toBeFocused();
  await field(page).fill(`otherleaf ${n.stamp}`.toUpperCase());
  await expect(options(page)).toHaveText([`${n.other}${n.beta}`]);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: n.other })).toBeVisible();
  await expect(page).toHaveURL(/\/s\//);
  // Opening clears the search.
  if (isPhone(page)) await page.keyboard.press("Control+k");
  await expect(field(page)).toHaveValue("");
});

test("Cmd-K works too, and pressing it again with text selects that text", async ({ page }) => {
  const n = await twoBranches(page);
  await page.reload();
  await showNavigator(page);
  await page.keyboard.press("Meta+k");
  await expect(field(page)).toBeFocused();
  await field(page).fill(n.stamp);
  await expect(options(page)).toHaveCount(5);
  // Focus elsewhere, then Ctrl-K comes back to the field with the query still there.
  await field(page).evaluate((el) => (el as HTMLInputElement).blur());
  await expect(field(page)).not.toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(field(page)).toBeFocused();
  await page.keyboard.type("zz-replaced");
  await expect(field(page)).toHaveValue("zz-replaced");
});

test("a click on a match opens it; Enter and arrows with no match do nothing", async ({ page }) => {
  const n = await twoBranches(page);
  await page.reload();
  await showNavigator(page);
  await page.keyboard.press("Control+k");
  await field(page).fill("zz-no-such-space-qa");
  await expect(navigator(page).getByText("No spaces match")).toBeVisible();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(navigator(page).getByText("No spaces match")).toBeVisible();
  await expect(field(page)).toHaveValue("zz-no-such-space-qa");

  await field(page).fill(n.inner);
  await expect(options(page)).toHaveText([`${n.inner}${n.alpha}`]);
  await options(page).first().click();
  await expect(page.getByRole("heading", { name: n.inner })).toBeVisible();
});

test("Esc clears the query and shows the list again; whitespace alone isn't a search", async ({ page }) => {
  await page.reload();
  await showNavigator(page);
  await page.keyboard.press("Control+k");
  await field(page).fill("   ");
  await expect(page.getByRole("listbox", { name: "Matching spaces" })).toHaveCount(0);
  await expect(navigator(page).getByRole("button", { name: "local", exact: true })).toBeVisible();
  await field(page).fill("a");
  await expect(options(page).first()).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveValue("");
  await expect(navigator(page).getByRole("button", { name: "local", exact: true })).toBeVisible();
});

test("the Ctrl K hint shows only off the phone", async ({ page }) => {
  await page.reload();
  await showNavigator(page);
  await expect(navigator(page).locator(".ms-search kbd")).toBeVisible({ visible: !isPhone(page) });
});
