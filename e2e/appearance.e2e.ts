import { expect, type Page, test } from "@playwright/test";

/** A value as `.ms` (the App's root) computes it: a CSS property or a token. */
const appStyle = (page: Page, prop: string) =>
  page
    .locator(".ms")
    .first()
    .evaluate((el, p) => getComputedStyle(el).getPropertyValue(p).trim(), prop);
const rootSize = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
const panel = (page: Page, name: string) => page.getByRole("region", { name });

async function openAppSettings(page: Page) {
  await page.goto("/admin/appearance");
  await expect(page.locator("#ms-admin-title")).toHaveText("Appearance");
}

test("text size: A+ grows the text like Ctrl +, and reset goes back", async ({ page }) => {
  await openAppSettings(page);
  const size = panel(page, "Text");
  await expect(size.getByLabel("Text size")).toHaveText("100%");
  await size.getByRole("button", { name: "Larger text" }).click();
  await size.getByRole("button", { name: "Larger text" }).click();
  await expect(size.getByLabel("Text size")).toHaveText("122%");
  expect(await rootSize(page)).toBe("22px");
  await expect(size.getByRole("button", { name: "Larger text" })).toBeDisabled();
  // Zooming is the same setting.
  await page.keyboard.press("Control+Minus");
  await expect(size.getByLabel("Text size")).toHaveText("111%");
  await size.getByRole("button", { name: /^Reset/ }).click();
  await expect(size.getByLabel("Text size")).toHaveText("100%");
  expect(await rootSize(page)).toBe("18px");
});

test("fonts apply at once and a reload keeps them", async ({ page }) => {
  await openAppSettings(page);
  const font = panel(page, "Text");
  await font.getByRole("combobox", { name: "Font", exact: true }).click();
  await page.getByRole("option", { name: "IBM Plex Sans" }).click();
  await font.getByRole("combobox", { name: "Code font" }).click();
  await page.getByRole("option", { name: "IBM Plex Mono" }).click();
  await font.getByRole("combobox", { name: "Style" }).click();
  await page.getByRole("option", { name: "Light" }).click();
  await expect.poll(() => appStyle(page, "font-family")).toMatch(/^"IBM Plex Sans Variable"/);
  expect(await appStyle(page, "--mono")).toMatch(/^"IBM Plex Mono"/);
  expect(await appStyle(page, "font-weight")).toBe("300");
  await page.reload();
  await expect(font.getByRole("combobox", { name: "Font", exact: true })).toHaveText("IBM Plex Sans");
  expect(await appStyle(page, "font-family")).toMatch(/^"IBM Plex Sans Variable"/);
});

test("picking Paper restyles the App, dialogs included, and a reload keeps it", async ({ page }) => {
  await openAppSettings(page);
  const schemes = page.getByRole("radiogroup", { name: "Color scheme" });
  await expect(schemes.getByRole("radio", { name: "Swiss" })).toBeChecked();
  await schemes.getByText("Paper").click();
  await expect(schemes.getByRole("radio", { name: "Paper" })).toBeChecked();
  await expect.poll(() => appStyle(page, "background-color")).toBe("rgb(247, 246, 243)");
  expect(await appStyle(page, "color-scheme")).toBe("light");
  await page.reload();
  await expect(schemes.getByRole("radio", { name: "Paper" })).toBeChecked();
  // A dialog is in the scheme too.
  await page.getByRole("button", { name: "Custom scheme" }).click();
  const dialog = page.getByRole("dialog", { name: "New scheme" });
  expect(await dialog.evaluate((d) => getComputedStyle(d).backgroundColor)).not.toBe("rgb(21, 23, 26)");
  await expect(dialog.getByLabel("Name")).toHaveValue("Paper copy");
});

test("a custom scheme: edit a token live, save it, duplicate it, delete the copy, and a reload keeps it", async ({
  page,
}) => {
  await openAppSettings(page);
  await page.getByRole("button", { name: "Custom scheme" }).click();
  let dialog = page.getByRole("dialog", { name: "New scheme" });
  await expect(dialog.getByLabel("Name")).toHaveValue("Swiss copy");
  await dialog.getByLabel("Name").fill("Mine");
  await dialog.getByText("All colors").click();
  const accent = dialog.getByLabel("Accent hex", { exact: true });
  await accent.fill("#zz");
  await expect(accent).toHaveAttribute("aria-invalid", "true");
  await accent.fill("#3366ff");
  await expect.poll(() => appStyle(page, "--accent")).toBe("#3366ff");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Edit Mine" }).click();
  await page.getByRole("dialog", { name: "Edit scheme" }).getByRole("button", { name: "Duplicate" }).click();
  dialog = page.getByRole("dialog", { name: "New scheme" });
  await expect(dialog.getByLabel("Name")).toHaveValue("Mine copy");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: "Edit Mine copy" }).click();
  await page.getByRole("dialog", { name: "Edit scheme" }).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: "Delete Mine copy?" }).getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  const schemes = page.getByRole("radiogroup", { name: "Color scheme" });
  await expect(schemes.getByRole("radio")).toHaveCount(6);
  // The copy was in use; deleting it goes back to Swiss.
  await expect(schemes.getByRole("radio", { name: "Swiss" })).toBeChecked();
  await schemes.getByText("Mine").click();
  await page.reload();
  await expect(schemes.getByRole("radio", { name: "Mine" })).toBeChecked();
  expect(await appStyle(page, "--accent")).toBe("#3366ff");
  await page.getByRole("button", { name: "Edit Mine" }).click();
  await expect(page.getByRole("dialog", { name: "Edit scheme" }).getByLabel("Accent hex", { exact: true })).toHaveValue(
    "#3366ff",
  );
});
