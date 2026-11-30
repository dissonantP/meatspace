import { expect, type Page, test } from "@playwright/test";

const SHOTS = process.env.QA_SHOTS;

async function openSpace(page: Page) {
  const title = `Shortcuts ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const res = await page.request.post("/api/spaces", { data: { name: title } });
  expect(res.ok()).toBe(true);
  const { id } = (await res.json()) as { id: string };
  await page.goto(`/s/${id}`);
  await expect(page.getByRole("region", { name: title, exact: true })).toBeVisible();
  return title;
}

const dialog = (page: Page) => page.getByRole("dialog", { name: "Keyboard shortcuts" });

test("on a space view, ? opens the shortcuts list and Esc closes it, focus going back", async ({ page }, info) => {
  await openSpace(page);
  const tab = page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Subspaces" });
  await tab.focus();
  // A focused button isn't a text field, so ? still opens it.
  await page.keyboard.press("Shift+Slash");
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).locator("dt")).toHaveText([
    "Keyboard shortcuts",
    "Jump to space",
    "Close dialog or menu",
    "Text size",
    "Reset text size",
    "Send",
    "New line",
    "Commands and skills",
  ]);
  await expect(dialog(page).locator("kbd")).toHaveText([
    "?",
    "Ctrl K",
    "Esc",
    "Ctrl +",
    "Ctrl −",
    "Ctrl 0",
    "Enter",
    "Shift Enter",
    "/",
  ]);
  // Only one dialog, and it's fully on screen.
  await expect(page.locator("dialog[open]")).toHaveCount(1);
  const box = await dialog(page).boundingBox();
  const vp = page.viewportSize();
  if (!box || !vp) throw new Error("no dialog box or viewport");
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(vp.width);
  expect(box.y + box.height).toBeLessThanOrEqual(vp.height);
  // Tab stays inside the dialog.
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(dialog(page).getByRole("button", { name: "Close" })).toBeFocused();
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${info.project.name}-open.png` });
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toBeHidden();
  await expect(tab).toBeFocused();
  // Reopens after closing, and a reload starts closed.
  await page.keyboard.press("Shift+Slash");
  await expect(dialog(page)).toBeVisible();
  await page.reload();
  await expect(
    page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Subspaces" }),
  ).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});

test("Ctrl ?, Alt ? and a plain / don't open it; a click on the overlay closes it", async ({ page }) => {
  await openSpace(page);
  await page.keyboard.press("Control+Shift+Slash");
  await page.keyboard.press("Alt+Shift+Slash");
  await page.keyboard.press("Slash");
  await expect(dialog(page)).toHaveCount(0);
  await page.keyboard.press("Shift+Slash");
  await expect(dialog(page)).toBeVisible();
  // On a phone the dialog fills the screen, so there's no overlay to click.
  if ((page.viewportSize()?.width ?? 0) > 700) {
    await page.mouse.click(2, 2);
    await expect(dialog(page)).toBeHidden();
  }
});

test("? in an input, a textarea or an editable element types a ?", async ({ page }) => {
  await openSpace(page);
  // The App has no text field of its own yet (the composer comes in task 100), so the test adds them.
  await page.evaluate(() => {
    document.body.append(Object.assign(document.createElement("input"), { id: "qa-input" }));
    document.body.append(Object.assign(document.createElement("textarea"), { id: "qa-area" }));
    const div = Object.assign(document.createElement("div"), { id: "qa-edit" });
    div.contentEditable = "true";
    document.body.append(div);
  });
  for (const id of ["qa-input", "qa-area"]) {
    await page.locator(`#${id}`).focus();
    await page.keyboard.type("why?");
    await expect(page.locator(`#${id}`)).toHaveValue("why?");
  }
  await page.locator("#qa-edit").focus();
  await page.keyboard.type("why?");
  await expect(page.locator("#qa-edit")).toHaveText("why?");
  await expect(dialog(page)).toHaveCount(0);
});

test("the listed text size keys work while the list is open", async ({ page }) => {
  await openSpace(page);
  await page.evaluate(() => localStorage.removeItem("meatspace.textSize"));
  await page.keyboard.press("Shift+Slash");
  await expect(dialog(page)).toBeVisible();
  const size = () => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
  const before = await size();
  await page.keyboard.press("Control+Equal");
  await expect.poll(size).not.toBe(before);
  await page.keyboard.press("Control+0");
  await expect.poll(size).toBe(before);
  await expect(dialog(page)).toBeVisible();
});
