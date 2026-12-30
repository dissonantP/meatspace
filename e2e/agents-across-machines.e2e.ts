import { expect, test } from "@playwright/test";

test("Other machines say whether agents can create agents on other machines", async ({ page }, info) => {
  await page.goto("/admin/hosts");
  const setting = page.getByLabel("Agents on the main machine can create agents on other machines");
  await setting.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("setting.png") });
  // It's app-wide, so only one project at a time can change it.
  if (info.project.name !== "laptop") return;
  await expect(setting).toBeChecked();
  // It changes once saved.
  await setting.click();
  await expect(setting).not.toBeChecked();
  await page.reload();
  await expect(setting).not.toBeChecked();
  await setting.click();
  await expect(setting).toBeChecked();
});
