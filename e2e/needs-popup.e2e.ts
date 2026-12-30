import { expect, test } from "@playwright/test";

// The pop-up for what needs you (565) stays until closed, so it takes room of its own and covers no buttons.

test("the pop-up sits above the page, not over it, until it's closed", async ({ page }) => {
  await page.goto("/");
  // The login's state marks it as popped already (e2e/login.setup.ts).
  await page.evaluate(() => localStorage.removeItem("meatspace.popped"));
  await page.goto("/admin/workflows");
  const popup = page.locator(".ms-toast", { hasText: "Your notifications reach nobody" });
  await expect(popup).toBeVisible();
  const [box, body] = [await popup.boundingBox(), await page.locator("main").boundingBox()];
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual((body?.y ?? 0) + 1);
  await popup.getByRole("button", { name: /^Dismiss/ }).click();
  await expect(popup).toHaveCount(0);
});
