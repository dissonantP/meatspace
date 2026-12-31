import { expect, type Locator, type Page, test } from "@playwright/test";

// Task 557: the color scheme editor's "ask agent", with playwright.config.ts's fake agent.

const accent = (page: Page) =>
  page
    .locator(".ms")
    .first()
    .evaluate((el) => getComputedStyle(el).getPropertyValue("--accent").trim());

test("describe a look: an agent's colors show across the App, and only Save keeps them", async ({ page }, info) => {
  await page.goto("/admin/appearance");
  const schemes = page.getByRole("radiogroup", { name: "Color scheme" }).getByRole("radio");
  await expect(schemes).toHaveCount(5);
  const before = await accent(page);
  await page.getByRole("button", { name: "Custom scheme" }).click();
  const dialog = page.getByRole("dialog", { name: "New scheme" });
  const ask = dialog.getByRole("button", { name: "Ask an agent" });
  await expect(ask).toBeDisabled();
  await expect(dialog.getByLabel("Accent hex", { exact: true })).toBeHidden();
  await page.screenshot({ path: info.outputPath("start.png") });

  const colorOf = (el: Locator) => el.evaluate((e) => getComputedStyle(e).getPropertyValue("--accent").trim());
  await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
  await dialog.getByLabel("Describe the look").fill("a forest at night");
  await ask.click();
  await expect.poll(() => accent(page), { timeout: 30_000 }).toBe("#ff00aa");
  // The preview is in the answer's colors, the editor still in the scheme in use.
  expect(await colorOf(dialog.locator(".ms-mini"))).toBe("#ff00aa");
  expect(await colorOf(dialog)).toBe(before);
  await expect(dialog.getByLabel("Ask for changes")).toHaveValue("a forest at night");
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("answered.png") });
  // Something would be lost, so Esc and a click outside leave it open.
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.click(2, 200);
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => accent(page)).toBe(before);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(schemes).toHaveCount(5);

  await page.getByRole("button", { name: "Custom scheme" }).click();
  await dialog.getByLabel("Describe the look").fill("something unreadable");
  await ask.click();
  await expect(dialog.getByRole("status")).toContainText("Low contrast, so hard to read: Text", { timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("low-contrast.png") });
  await dialog.getByRole("button", { name: "Save" }).click();
  const anyway = page.getByRole("dialog", { name: "Save hard-to-read text?" });
  await anyway.getByRole("button", { name: "Cancel" }).click();
  await expect(schemes).toHaveCount(5);
  // A change asked for, then one color by hand.
  await dialog.getByLabel("Ask for changes").fill("readable again");
  await ask.click();
  await expect(ask).toBeEnabled({ timeout: 30_000 });
  await dialog.getByText("All colors").click();
  await dialog.getByLabel("Text hex", { exact: true }).fill("#f0f0f0");
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await dialog.getByLabel("Name").fill("Forest");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.reload();
  await expect(page.getByRole("radio", { name: "Forest" })).toBeChecked();
  expect(await accent(page)).toBe("#ff00aa");

  await page.getByRole("button", { name: "Edit Forest" }).click();
  await page.getByRole("dialog", { name: "Edit scheme" }).getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog", { name: "Delete Forest?" }).getByRole("button", { name: "Delete" }).click();
});
