import { expect, type Page, test } from "@playwright/test";

async function openDialog(page: Page, name: string) {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  const opener = page.getByRole("button", { name, exact: true });
  await opener.click();
  return { opener, dialog: page.getByRole("dialog") };
}

test("the dialog keeps focus inside, closes on Esc and gives focus back", async ({ page }, info) => {
  const { opener, dialog } = await openDialog(page, "Open dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toHaveAccessibleName("Rename space");
  await expect(dialog.getByRole("button")).toHaveText(["Cancel", "Save"]);
  await page.screenshot({ path: info.outputPath("dialog.png") });
  // Save needs a name.
  await dialog.getByLabel("Name").fill("");
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  await dialog.getByLabel("Name").fill("meatspace");
  // A drag from the field out onto the overlay keeps it open.
  const field = await dialog.getByLabel("Name").boundingBox();
  if (field) {
    await page.mouse.move(field.x + 5, field.y + 5);
    await page.mouse.down();
    await page.mouse.move(2, 2);
    await page.mouse.up();
    await expect(dialog).toBeVisible();
  }

  // Tab through it twice over: focus never leaves.
  for (let i = 0; i < 7; i++) {
    await page.keyboard.press("Tab");
    expect(await dialog.evaluate((d) => d.contains(document.activeElement))).toBe(true);
  }
  // Shift+Tab wraps from the first control to the last.
  await dialog.getByLabel("Name").focus();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("button", { name: "Save" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  // Cancel closes it and gives focus back too.
  await opener.click();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();

  if (info.project.name === "phone") return;
  // A click on the overlay closes it too.
  await opener.click();
  await page.mouse.click(5, 5);
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
});

test("the dialog fills the screen on a phone", async ({ page }, info) => {
  const { dialog } = await openDialog(page, "Open dialog");
  const box = await dialog.boundingBox();
  const viewport = page.viewportSize();
  if (!box || !viewport) throw new Error("no layout");
  if (info.project.name === "phone") {
    expect(box).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });
  } else {
    expect(box.width).toBeLessThan(viewport.width);
  }
  // The footer sits at the bottom of the dialog.
  const foot = await dialog.locator("footer").boundingBox();
  expect(foot && foot.y + foot.height).toBeGreaterThan(box.y + box.height - 20);
});

test("a destructive dialog's primary is the danger button, outlined in the danger color", async ({ page }, info) => {
  const { dialog } = await openDialog(page, "Open delete dialog");
  const del = dialog.getByRole("button", { name: "Delete" });
  await expect(del).toHaveClass("danger");
  // Its text is the danger color, unlike Cancel's.
  const tone = (name: string) => dialog.getByRole("button", { name }).evaluate((b) => getComputedStyle(b).color);
  expect(await tone("Delete")).not.toBe(await tone("Cancel"));
  // A shadow and a darkened overlay behind it.
  const look = await dialog.evaluate((d) => ({
    shadow: getComputedStyle(d).boxShadow,
    overlay: getComputedStyle(d, "::backdrop").backgroundColor,
  }));
  expect(look.shadow).not.toBe("none");
  expect(look.overlay).toMatch(/^rgba\(0, 0, 0, 0\.[5-9]/);
  await page.screenshot({ path: info.outputPath("delete.png") });
  await del.click();
  await expect(dialog).toBeHidden();
});

test("Enter in a field submits the dialog", async ({ page }) => {
  const { dialog } = await openDialog(page, "Open dialog");
  await dialog.getByLabel("Name").press("Enter");
  await expect(dialog).toBeHidden();
});
