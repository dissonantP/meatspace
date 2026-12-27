import { expect, test } from "@playwright/test";

test("App settings say which agents can create agents on other machines", async ({ page }, info) => {
  await page.goto("/admin/app");
  const setting = page.getByRole("group", { name: "Agents can create agents on other machines" });
  await expect(setting).toBeVisible();
  await setting.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("setting.png") });
  // It's app-wide, so only one project at a time can change it.
  if (info.project.name !== "laptop") return;
  const fromHere = setting.getByLabel("Only from Meatspace's machine");
  await expect(fromHere).toBeChecked();
  await setting.getByText("No", { exact: true }).click();
  await expect(setting.getByLabel("No", { exact: true })).toBeChecked();
  await page.reload();
  await expect(setting.getByLabel("No", { exact: true })).toBeChecked();
  await setting.getByText("Only from Meatspace's machine").click();
  await expect(fromHere).toBeChecked();
});
