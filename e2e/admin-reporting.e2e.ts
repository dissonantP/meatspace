import { expect, type Page, test } from "@playwright/test";

// Admin › Reporting (tasks 128, 129, 130): how it looks at each width.
const section = (page: Page) => page.locator(".ms-admin-section");
const panel = (page: Page, name: string) => section(page).getByRole("region", { name });

async function openReporting(page: Page) {
  await page.goto("/admin/reporting");
  await expect(section(page).getByRole("heading", { name: "Reporting" })).toBeVisible();
}

test("the section at each width", async ({ page }, info) => {
  await openReporting(page);
  await expect(
    panel(page, "Defaults for new spaces").getByRole("combobox", { name: "Hear about subspaces" }),
  ).toBeVisible();
  for (const name of ["Space summary", "Briefing", "Report tool description"])
    await expect(panel(page, "Prompts").getByRole("button", { name, exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("reporting.png"), fullPage: true });
  await panel(page, "Prompts").getByRole("button", { name: "Space summary", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Space summary" });
  await expect(dialog.getByRole("textbox", { name: "Prompt" })).not.toBeEmpty();
  await page.screenshot({ path: info.outputPath("prompt-dialog.png") });
  await dialog.getByRole("button", { name: "Close" }).click();
});

// The flows that change app-wide settings are in e2e/admin-reporting-qa.e2e.ts, so they never run in parallel with each other.
