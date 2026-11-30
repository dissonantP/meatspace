import { expect, type Page, test } from "@playwright/test";

// Admin › Notifications (tasks 145, 146, 147): how it looks at each width. Its settings are
// app-wide; the flows that change them are QA's.
const section = (page: Page) => page.locator(".ms-admin-section");
const panel = (page: Page, name: string) => section(page).getByRole("region", { name });

test("the section at each width", async ({ page }, info) => {
  await page.goto("/admin/notifications");
  await expect(section(page).getByRole("heading", { name: "Notifications" })).toBeVisible();
  await expect(section(page).getByRole("radiogroup", { name: "Default notifier" })).toBeVisible();
  for (const name of ["User key", "App token"])
    await expect(panel(page, "Pushover").getByLabel(name)).toHaveAttribute("type", "password");
  for (const name of ["is blocked", "crashed", "has new updates"])
    await expect(panel(page, "Alert me when a space").getByRole("switch", { name })).toBeVisible();
  // The e2e server is plain http on 127.0.0.1, which counts as secure: push can be turned on.
  await expect(panel(page, "This device").getByRole("switch", { name: "Push notifications" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("notifications.png"), fullPage: true });
});
