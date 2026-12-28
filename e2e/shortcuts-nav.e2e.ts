import { expect, type Page, test } from "@playwright/test";

const SHOTS = process.env.QA_SHOTS;
const dialog = (page: Page) => page.getByRole("dialog", { name: "Keyboard shortcuts" });
const unique = () => Math.random().toString(36).slice(2, 7);

async function make(page: Page, name: string, parent?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parent && { parentId: parent }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Opens `path` and waits for the spaces, which are read after the page loads. */
async function load(page: Page, path: string) {
  const read = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/spaces");
  await page.goto(path);
  await read;
}

/** A parent with one subspace, then a sibling after it. */
async function tree(page: Page) {
  const tag = unique();
  const a = await make(page, `A ${tag}`);
  const child = await make(page, `A child ${tag}`, a);
  const b = await make(page, `B ${tag}`);
  return { a, child, b, tag };
}

test.afterEach(async ({ page }) => {
  for (const id of ["nextSpace", "focusSidebar"])
    await page.request.put(`/api/settings/shortcuts/${id}`, { data: { keys: null } });
});

const sidebar = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const rowOf = (page: Page, name: string) => sidebar(page).getByRole("button", { name, exact: true });
const at = (page: Page, id: string) => expect(page).toHaveURL(new RegExp(`/s/${id}(\\?|$)`));

test("Alt ↓ and ↑ go through the shown rows from the message box, expanding nothing", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "the phone hides the sidebar beside an open space");
  const { a, b, tag } = await tree(page);
  await page.goto(`/s/${a}`);
  await page.getByRole("textbox", { name: "Message" }).focus();
  await page.keyboard.press("Alt+ArrowDown");
  await at(page, b);
  await page.keyboard.press("Alt+ArrowUp");
  await at(page, a);
  await expect(rowOf(page, `A child ${tag}`)).toHaveCount(0);
});

test("Alt Enter expands and collapses the open space; then Alt ↓ reaches the subspace", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "the phone hides the sidebar beside an open space");
  const { a, child, tag } = await tree(page);
  await page.goto(`/s/${a}`);
  const row = rowOf(page, `A child ${tag}`);
  await expect(rowOf(page, `A ${tag}`)).toBeVisible();
  await page.keyboard.press("Alt+Enter");
  await expect(row).toBeVisible();
  await page.keyboard.press("Alt+ArrowDown");
  await at(page, child);
  await page.keyboard.press("Alt+ArrowUp");
  await at(page, a);
  await page.keyboard.press("Alt+Enter");
  await expect(row).toHaveCount(0);
});

test("with the sidebar closed Alt ↓ still moves", async ({ page }) => {
  const { a, b } = await tree(page);
  await page.goto(`/s/${a}`);
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  if (await sidebar(page).isVisible()) await page.keyboard.press("Control+Backslash");
  await expect(sidebar(page)).toBeHidden();
  await page.keyboard.press("Alt+ArrowDown");
  await at(page, b);
});

test("Alt \\ focuses the sidebar, where the arrows move and Enter opens", async ({ page }, info) => {
  const { a, b, tag } = await tree(page);
  await page.goto(`/s/${a}`);
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await page.keyboard.press("Alt+Backslash");
  await expect(rowOf(page, `A ${tag}`)).toBeFocused();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-sidebar.png` });
  await page.keyboard.press("ArrowDown");
  await expect(rowOf(page, `B ${tag}`)).toBeFocused();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-sidebar-moved.png` });
  await page.keyboard.press("Enter");
  await at(page, b);
});

test("Alt ↓ then Alt / types in that space's message box, from the sidebar or another tab", async ({ page }) => {
  const { a, b, tag } = await tree(page);
  await page.goto(`/s/${a}`);
  const box = page.getByRole("textbox", { name: "Message" });
  await expect(box).toBeVisible();
  await page.keyboard.press("Alt+Backslash");
  await page.keyboard.press("Alt+ArrowDown");
  await at(page, b);
  await page.keyboard.press("Alt+Slash");
  await expect(box).toBeFocused();
  await page.keyboard.type("hello");
  await expect(box).toHaveValue("hello");
  // After what's written, wherever the cursor was left.
  await page.keyboard.press("Home");
  await page.keyboard.press("Alt+Backslash");
  await expect(rowOf(page, `B ${tag}`)).toBeFocused();
  await page.keyboard.press("Alt+Slash");
  await page.keyboard.type("!");
  await expect(box).toHaveValue("hello!");
  // From another tab: to Chat.
  await load(page, `/s/${b}/files`);
  await expect(page.getByRole("tabpanel", { name: "Files" })).toBeVisible();
  await page.keyboard.press("Alt+Slash");
  await expect(box).toBeFocused();
  await page.keyboard.type(" there");
  await expect(box).toHaveValue("hello! there");
  // With no space open, the one you were last in.
  await load(page, "/tracker");
  await expect(page.getByRole("region", { name: "Running" })).toBeVisible();
  await page.keyboard.press("Alt+Slash");
  await expect(page).toHaveURL(new RegExp(`/s/${b}/chat(\\?|$)`));
  await expect(box).toBeFocused();
});

test("Ctrl ? opens the editor; a key is changed, clashes are shown, and reset", async ({ page }, info) => {
  const { a, b } = await tree(page);
  await page.goto(`/s/${a}`);
  await page.getByRole("textbox", { name: "Message" }).focus();
  await page.keyboard.press("Control+Shift+Slash");
  const change = dialog(page).getByRole("button", { name: /^Change Next space/ });
  await change.click();
  // Esc gives up without closing the dialog.
  await page.keyboard.press("Escape");
  await expect(change).toContainText("Alt ↓");
  await change.click();
  await page.keyboard.press("Control+k");
  await expect(dialog(page).getByText("Same keys as: Jump to space")).toBeVisible();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-overlay.png` });
  await change.click();
  await page.keyboard.press("Alt+j");
  await expect(change).toContainText("Alt J");
  await page.keyboard.press("Control+Shift+Slash");
  await expect(dialog(page)).toBeHidden();
  await page.reload();
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await page.goto("/admin/shortcuts");
  await expect(page.getByRole("button", { name: /^Change Next space/ })).toContainText("Alt J");
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-settings.png` });
  // The changed keys are read from the server after the page loads.
  const read = page.waitForResponse("**/api/settings/shortcuts");
  await page.goto(`/s/${a}`);
  await read;
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  await page.keyboard.press("Alt+j");
  await at(page, b);
  await page.keyboard.press("Shift+Slash");
  await dialog(page).getByRole("button", { name: "Reset Next space" }).click();
  await expect(change).toContainText("Alt ↓");
});

test("Alt Shift → and ← move the focused pin", async ({ page }, info) => {
  test.skip(info.project.name === "phone", "a hardware keyboard's keys");
  const { a, b, tag } = await tree(page);
  for (const id of [a, b]) await page.request.put(`/api/settings/pins/${id}/chat`);
  await page.goto(`/s/${a}`);
  const pins = page.getByRole("navigation", { name: "Pinned" }).locator(".ms-pin-name");
  await expect(pins).toHaveText([`A ${tag}`, `B ${tag}`]);
  await page.getByRole("button", { name: `A ${tag}, Chat`, exact: true }).focus();
  await page.keyboard.press("Alt+Shift+ArrowRight");
  await expect(pins).toHaveText([`B ${tag}`, `A ${tag}`]);
  await page.keyboard.press("Alt+Shift+ArrowLeft");
  await expect(pins).toHaveText([`A ${tag}`, `B ${tag}`]);
  for (const id of [a, b]) await page.request.delete(`/api/settings/pins/${id}/chat`);
});
