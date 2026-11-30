import { expect, type Page, test } from "@playwright/test";

async function openComponents(page: Page) {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
}

/** Whether the dialog named `name` lies wholly inside the viewport. */
async function inViewport(page: Page, name: string) {
  const box = await page.getByRole("dialog", { name }).boundingBox();
  const size = page.viewportSize();
  if (!box || !size) return false;
  return box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height;
}

test("the info card opens beside its icon and closes on Esc or a click elsewhere", async ({ page }, info) => {
  await openComponents(page);
  const icon = page.getByRole("button", { name: "About Hear about subspaces" });
  const card = page.getByRole("dialog", { name: "Hear about subspaces" });
  await icon.click();
  await expect(card).toBeVisible();
  await expect(card).toContainText("With next message");
  // Just below or above the icon, spanning it, once it has followed any scroll the click made.
  await expect
    .poll(async () => {
      const i = await icon.boundingBox();
      const c = await card.boundingBox();
      if (!c || !i) return false;
      const gap = Math.max(c.y - (i.y + i.height), i.y - (c.y + c.height));
      return c.x <= i.x && c.x + c.width >= i.x + i.width && gap >= 0 && gap < i.height;
    })
    .toBe(true);
  await page.screenshot({ path: info.outputPath("info-card.png") });

  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();

  await icon.click();
  await expect(card).toBeVisible();
  // A click on the card itself keeps it open.
  await card.click();
  await expect(card).toBeVisible();
  await page.getByRole("heading", { name: "Info card" }).click();
  await expect(card).toBeHidden();

  // The icon toggles it.
  await icon.click();
  await expect(card).toBeVisible();
  await icon.click();
  await expect(card).toBeHidden();
});

test("near the window edge the info card stays inside the viewport", async ({ page }) => {
  await openComponents(page);
  // At the right edge of the page.
  await page.getByRole("button", { name: "About Summary prompt" }).click();
  await expect(page.getByRole("dialog", { name: "Summary prompt" })).toBeVisible();
  expect(await inViewport(page, "Summary prompt")).toBe(true);
  await page.keyboard.press("Escape");

  // At the bottom of the window it opens above its icon.
  const icon = page.getByRole("button", { name: "About Hear about subspaces" });
  await icon.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await icon.click();
  const card = page.getByRole("dialog", { name: "Hear about subspaces" });
  await expect(card).toBeVisible();
  expect(await inViewport(page, "Hear about subspaces")).toBe(true);
  const i = await icon.boundingBox();
  const c = await card.boundingBox();
  expect(c && i && c.y + c.height <= i.y).toBe(true);
});

test("on a short window the info card never covers its icon", async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openComponents(page);
  const icon = page.getByRole("button", { name: "About Hear about subspaces" });
  await icon.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await icon.click();
  const card = page.getByRole("dialog", { name: "Hear about subspaces" });
  await expect(card).toBeVisible();
  expect(await inViewport(page, "Hear about subspaces")).toBe(true);
  const i = await icon.boundingBox();
  const c = await card.boundingBox();
  expect(c && i && (c.y >= i.y + i.height || c.y + c.height <= i.y)).toBe(true);
});

test("the info card opens from the keyboard, Esc gives focus back to its icon, and one card opens at a time", async ({
  page,
}) => {
  await openComponents(page);
  const icon = page.getByRole("button", { name: "About Hear about subspaces" });
  const card = page.getByRole("dialog", { name: "Hear about subspaces" });
  await icon.focus();
  await page.keyboard.press("Enter");
  await expect(card).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card).toBeHidden();
  await expect(icon).toBeFocused();

  // Opening the other card closes this one.
  await icon.click();
  await expect(card).toBeVisible();
  await page.getByRole("button", { name: "About Summary prompt" }).click();
  await expect(page.getByRole("dialog", { name: "Summary prompt" })).toBeVisible();
  await expect(card).toBeHidden();
});
