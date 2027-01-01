import { expect, type Page, test } from "@playwright/test";
import { pin, pinRow, unpinAll } from "./pins";

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const sidebarToggle = (page: Page) => page.getByRole("button", { name: /^Toggle spaces sidebar/ });
const modeToggle = (page: Page) => navigator(page).getByRole("radiogroup", { name: "Navigator mode" });
const row = (page: Page, name: string) => navigator(page).locator(".ms-row", { hasText: name });
const opener = (page: Page, name: string) => row(page, name).getByRole("button", { name, exact: true });
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 700;
const shots = process.env.QA_SHOTS;

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

async function chain(page: Page, depth = 4, prefix = "Lvl") {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const names = Array.from({ length: depth }, (_, i) => `${prefix}${i + 1} ${stamp}`);
  const ids: string[] = [];
  for (const name of names) ids.push(await newSpace(page, name, ids.at(-1)));
  return { names, ids };
}

async function showNavigator(page: Page) {
  const toggle = sidebarToggle(page);
  if (isPhone(page) && (await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(navigator(page)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("meatspace.navigatorExpanded"));
});

test.afterEach(({ page }) => unpinAll(page));

test("QA: the mode is remembered when the App is opened again at its plain address", async ({ page }) => {
  await page.goto("/");
  await showNavigator(page);
  await modeToggle(page).getByTitle("Pinned", { exact: true }).click();
  await expect(page).toHaveURL(/mode=pinned/);
  await page.goto("/");
  await showNavigator(page);
  await expect(modeToggle(page).getByRole("radio", { name: "Pinned" })).toBeChecked();
});

test("QA: user flow by keyboard and mouse, four levels, Home/End, rows keep the row style, reload", async ({
  page,
}, info) => {
  const { names } = await chain(page, 4);
  const [one, two, three, four] = names as [string, string, string, string];
  await page.goto("/");
  await showNavigator(page);
  await modeToggle(page).getByTitle("Folders", { exact: true }).click();
  await expect(opener(page, "local")).toBeVisible();
  await expect(row(page, one)).toBeVisible();

  // Expand all four levels by keyboard.
  await opener(page, one).focus();
  for (const [, below] of [
    [one, two],
    [two, three],
    [three, four],
  ] as const) {
    await page.keyboard.press("ArrowRight");
    await expect(row(page, below)).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(opener(page, below)).toBeFocused();
  }
  // Right on a leaf does nothing.
  await page.keyboard.press("ArrowRight");
  await expect(opener(page, four)).toBeFocused();
  // Same row style: state dot and ⋯ menu on tree rows.
  // An idle dot keeps its slot but is hidden.
  await expect(row(page, four).locator('.ms-st[data-state="idle"]')).toHaveCount(1);
  await expect(row(page, four).getByRole("button", { name: /more|menu|⋯|actions/i })).toHaveCount(1);
  // Home / End.
  await page.keyboard.press("Home");
  // The first row is a machine's header once other tests' spaces run on several.
  await expect(navigator(page).locator(".ms-nav-list .ms-row-open").first()).toBeFocused();
  await opener(page, "local").focus();
  // Left on Home (open) collapses, Right expands back.
  await page.keyboard.press("ArrowLeft");
  await expect(row(page, one)).toHaveCount(0);
  await page.keyboard.press("ArrowLeft");
  await expect(opener(page, "local")).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(row(page, four)).toBeVisible();
  await page.keyboard.press("End");
  const last = navigator(page).locator(".ms-nav-list .ms-row-open").last();
  await expect(last).toBeFocused();
  // Indent grows per level and the names don't clip.
  const xs = [];
  for (const n of names) xs.push((await opener(page, n).boundingBox())?.x ?? 0);
  for (let i = 1; i < xs.length; i++) expect(xs[i]).toBeGreaterThan(xs[i - 1] as number);
  if (shots) await page.screenshot({ path: `${shots}/tree-${info.project.name}.png` });

  await opener(page, four).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: four })).toBeVisible();
  await expect(page).toHaveURL(/mode=folders/);
  await page.reload();
  await showNavigator(page);
  await expect(modeToggle(page).getByRole("radio", { name: "Folders" })).toBeChecked();
  for (const n of names) await expect(row(page, n)).toBeVisible();
  await expect(row(page, four)).toHaveClass(/selected/);
  if (shots) await page.screenshot({ path: `${shots}/reload-${info.project.name}.png` });
});

test("QA: deep tree with long names, tree reacts to a new child and a delete", async ({ page }, info) => {
  // Nine spaces and several loads: more than 30 seconds on a busy machine.
  test.slow();
  const { names, ids } = await chain(page, 9, "A rather long space name to see clipping");
  await page.evaluate(
    (open) => localStorage.setItem("meatspace.navigatorExpanded", JSON.stringify(open)),
    ["home", ...ids],
  );
  await page.goto(`/s/${ids.at(-1)}?mode=folders`);
  await showNavigator(page);
  for (const n of names) await expect(row(page, n)).toBeVisible();
  if (shots) await page.screenshot({ path: `${shots}/deep-${info.project.name}.png` });
  // A new child appears under an expanded parent without reload.
  const extra = `Extra ${Date.now()}`;
  await newSpace(page, extra, ids[2]);
  await expect(row(page, extra)).toBeVisible();
  // Switching modes and back keeps expansion.
  await modeToggle(page).getByTitle("Pinned", { exact: true }).click();
  await modeToggle(page).getByTitle("Folders", { exact: true }).click();
  for (const n of names) await expect(row(page, n)).toBeVisible();
  await modeToggle(page).getByTitle("Pinned", { exact: true }).click();
  await expect(page).toHaveURL(/mode=pinned/);
  await page.reload();
  await showNavigator(page);
  await expect(modeToggle(page).getByRole("radio", { name: "Pinned" })).toBeChecked();
});

test("QA: corrupt saved expansion doesn't break the tree", async ({ page }) => {
  for (const bad of ["{}", "null", "5", "not json", '["nope"]']) {
    await page.evaluate((v) => localStorage.setItem("meatspace.navigatorExpanded", v), bad);
    await page.goto("/?mode=folders");
    await showNavigator(page);
    await expect(opener(page, "local")).toBeVisible();
  }
});

test("QA: opening a space from a pin, after collapsing its branch, leaves it collapsed", async ({ page }) => {
  const { names, ids } = await chain(page, 4);
  const [one, , , four] = names as [string, string, string, string];
  await page.goto(`/s/${ids[3]}?mode=folders`);
  await showNavigator(page);
  await expect(row(page, one)).toHaveClass(/selected/);
  await pin(page, ids[3] as string);
  // Open Home, then collapse the branch.
  await opener(page, "local").click();
  await showNavigator(page);
  await expect(row(page, four)).toHaveCount(0);
  await pinRow(page)
    .getByRole("button", { name: `${four}, Chat`, exact: true })
    .click();
  await expect(page.getByRole("heading", { name: four })).toBeVisible();
  await expect(page).toHaveURL(/mode=folders/);
  await showNavigator(page);
  await expect(row(page, one)).toHaveClass(/selected/);
  await expect(row(page, four)).toHaveCount(0);
});
