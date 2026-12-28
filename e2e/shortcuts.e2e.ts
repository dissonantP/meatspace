import { expect, test } from "@playwright/test";

test("? opens the keyboard shortcuts, Esc and ? close them", async ({ page }) => {
  await page.goto("/");
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await page.getByRole("button", { name: "Toggle spaces sidebar" }).waitFor();
  await page.keyboard.press("Shift+Slash");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Reset its text size")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Shift+Slash");
  await expect(dialog).toBeVisible();
  await page.keyboard.press("Shift+Slash");
  await expect(dialog).toBeHidden();
  await page.keyboard.press("Shift+Slash");
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

test("? in the composer types a ?", async ({ page }) => {
  await page.goto("/");
  const composer = page.getByRole("textbox", { name: "Message" });
  await composer.focus();
  await page.keyboard.press("Shift+Slash");
  await expect(composer).toHaveValue("?");
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeHidden();
});
