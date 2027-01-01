import { expect, type Page, test } from "@playwright/test";

/** Creates a space through the API and returns its id. */
async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Three levels deep, with names unique to this run; returns the deep space's name and its parents'. */
async function deepTree(page: Page) {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const names = { top: `Top ${stamp}`, mid: `Middle ${stamp}`, deep: `Needle ${stamp}` };
  const top = await newSpace(page, names.top);
  const mid = await newSpace(page, names.mid, top);
  await newSpace(page, names.deep, mid);
  return { ...names, stamp };
}

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const field = (page: Page) => page.getByRole("combobox", { name: "Jump to space" });
const results = (page: Page) => page.getByRole("listbox", { name: "Matching spaces" });
const jump = (page: Page) => page.keyboard.press("ControlOrMeta+k");

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("meatspace.navigatorOpen"));
});

test("Ctrl-K opens the closed navigator with search focused; a deep space is listed with its path, arrows and Enter open it, Esc clears", async ({
  page,
}, info) => {
  const n = await deepTree(page);
  await page.reload();
  const phone = (page.viewportSize()?.width ?? 0) <= 700;

  // Wait for the spaces to load, since the search field shows only then. Then close the sidebar; on a
  // phone it's closed already, since the App opens on a space (Home when fresh).
  if (phone) await expect(page.getByRole("heading", { name: "local" })).toBeVisible();
  else {
    await expect(field(page)).toBeVisible();
    await page.getByRole("button", { name: "Toggle spaces sidebar" }).click();
  }
  await expect(navigator(page)).toBeHidden();
  await jump(page);
  await expect(navigator(page)).toBeVisible();
  await expect(field(page)).toBeFocused();
  // The hint shows only off the phone.
  await expect(navigator(page).locator(".ms-search kbd")).toBeVisible({ visible: !phone });

  // The stamp matches all three, earliest match first and then by name; each path is its ancestors below Home.
  await field(page).fill(n.stamp);
  const options = results(page).getByRole("option");
  await expect(options).toHaveText([`${n.top}local`, `${n.mid}${n.top}`, `${n.deep}${n.top} / ${n.mid}`]);
  if (process.env.QA_SHOTS) await page.screenshot({ path: `${process.env.QA_SHOTS}/search-${info.project.name}.png` });

  // The first is picked; Up wraps round to the deep one.
  await expect(options.nth(0)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await expect(options.nth(2)).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: n.deep })).toBeVisible();

  // Esc clears the search and the list comes back.
  await jump(page);
  await field(page).fill("zz-no-such-space");
  await expect(navigator(page).getByText("No spaces match")).toBeVisible();
  if (process.env.QA_SHOTS)
    await page.screenshot({ path: `${process.env.QA_SHOTS}/search-empty-${info.project.name}.png` });
  await page.keyboard.press("Escape");
  await expect(field(page)).toHaveValue("");
  await expect(field(page)).not.toBeFocused();
  await expect(navigator(page).getByRole("button", { name: "local", exact: true })).toBeVisible();
});

test("the top bar's search icon shows while the navigator is closed and opens it with search focused; it's gone once open", async ({
  page,
}) => {
  // Closed with the toggle, as a phone starts open and ignores the saved state.
  await expect(page.getByRole("button", { name: "Toggle spaces sidebar" })).toBeVisible();
  if (await navigator(page).isVisible()) await page.getByRole("button", { name: "Toggle spaces sidebar" }).click();
  const icon = page.getByRole("button", { name: "Search spaces" });
  await expect(navigator(page)).toHaveCount(0);
  await icon.click();
  await expect(navigator(page)).toBeVisible();
  await expect(field(page)).toBeFocused();
  await expect(icon).toHaveCount(0);
});
