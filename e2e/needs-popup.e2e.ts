import type { Overview } from "@meatspace/shared";
import { expect, test } from "@playwright/test";

// The pop-up for what needs you (565) stays until closed, so it takes room of its own and covers no buttons.

const nobody: Overview["needs"][number] = {
  kind: "setup",
  id: "notifications",
  version: "device",
  short: "alerts reach nobody",
  title: "Your notifications reach nobody",
  detail: "No phone or browser has push on.",
  actions: [{ do: "dismiss", label: "Leave it off" }],
};

test("the pop-up sits above the page, not over it, until it's closed", async ({ page }) => {
  // The one server's devices and settings are every spec's (push-devices-qa leaves phones with push on), so the need
  // is put on this page's list rather than hoped for.
  await page.route("**/api/overview", async (route) => {
    const overview = (await (await route.fetch()).json()) as Overview;
    // Alone on the list, as a pop-up is titled with the first of what's new.
    await route.fulfill({ json: { ...overview, needs: [nobody] } });
  });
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
  // The list is polled, and a read may still be on its way.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
