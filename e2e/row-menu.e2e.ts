import { expect, type Page, test } from "@playwright/test";

// The space rows' ⋯ (216 follow-up): a tap opens the menu on touch, on every row; with a mouse it shows on the hovered row only.

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const rowOf = (page: Page, name: string) =>
  navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });

async function makeSpace(page: Page) {
  const name = `Row ${Date.now().toString(36).slice(-4)}`;
  const res = await page.request.post("/api/spaces", { data: { name } });
  expect(res.ok()).toBe(true);
  return name;
}

/** ⋯ shows on every row, in one column at the sidebar's right edge; a tap opens the menu, and so does a long press (a contextmenu event). */
async function touchFlow(page: Page) {
  const name = await makeSpace(page);
  const other = await makeSpace(page);
  await page.goto("/");
  // The toggle and the sidebar come in one render: asked before it, the sidebar looks closed and the tap closes it.
  await expect(page.getByRole("button", { name: "Toggle spaces sidebar" })).toBeVisible();
  if (!(await navigator(page).isVisible())) await page.getByRole("button", { name: "Toggle spaces sidebar" }).tap();
  await rowOf(page, name).getByRole("button", { name, exact: true }).tap();
  // On a phone opening a space closes the sidebar.
  if (!(await navigator(page).isVisible())) await page.getByRole("button", { name: "Toggle spaces sidebar" }).tap();
  const more = rowOf(page, name).getByRole("button", { name: "More" });
  const others = rowOf(page, other).getByRole("button", { name: "More" });
  await expect(more).toBeVisible();
  await expect(others).toBeVisible();
  const [a, b, nav] = await Promise.all([more.boundingBox(), others.boundingBox(), navigator(page).boundingBox()]);
  if (!a || !b || !nav) throw new Error("a menu button or the navigator isn't laid out");
  expect(Math.abs(a.x + a.width - (b.x + b.width))).toBeLessThan(1);
  expect(nav.x + nav.width - (a.x + a.width)).toBeLessThan(12);
  await more.tap();
  await expect(page.getByRole("menu", { name: "More" })).toBeVisible();
  await page.keyboard.press("Escape");
  await rowOf(page, other).dispatchEvent("contextmenu");
  await expect(page.getByRole("menu", { name: "More" })).toBeVisible();
}

test.describe("touch", () => {
  test.skip(({ hasTouch }) => !hasTouch, "needs a touch screen");
  test("phone: ⋯ on every row at the right edge; long press opens any row's menu", async ({ page }) => touchFlow(page));
});

test.describe("touch, fold open", () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 2000, height: 900 } });
  test("⋯ on every row at the right edge; long press opens any row's menu", async ({ page }, info) => {
    test.skip(info.project.name === "phone", "the phone project is its own device");
    await touchFlow(page);
  });
});

test.describe("pointer", () => {
  test.skip(({ hasTouch }) => hasTouch, "needs a mouse");

  test("⋯ shows on the hovered row only", async ({ page }) => {
    const name = await makeSpace(page);
    await page.goto("/");
    await page.mouse.move(1, 1);
    const more = rowOf(page, name).getByRole("button", { name: "More" });
    await expect(more).toHaveCSS("opacity", "0");
    await rowOf(page, name).hover();
    await expect(more).toHaveCSS("opacity", "1");
  });
});
