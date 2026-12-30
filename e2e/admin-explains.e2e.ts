import { expect, test } from "@playwright/test";

// Admin says what its pages are for and what to enter (task 541).

/** Admin's sections that explain themselves, each with words of what it says. */
const ADMIN_PAGES = [
  ["tasks", "run by themselves"],
  ["workflows", "drawn as a diagram"],
  ["roles", "instructions, tools and model"],
  ["instructions", "your agents follow"],
  ["sharing", "Copies your agents"],
  ["hosts", "runs agents on"],
  ["links", "until you allow it"],
  ["reporting", "what other spaces did"],
  ["notifications", "Alerts on your phone or computer"],
  ["agent-clis", "programs that run your agents"],
  ["spaces-folder", "New spaces get their own folders"],
  ["allowed-folders", "may work in"],
  ["app", "remembered by this browser"],
] as const;

test("each page that needs it says what it is for, under its title", async ({ page }) => {
  for (const [id, about] of ADMIN_PAGES) {
    await page.goto(`/admin/${id}`);
    await expect(page.locator(".ms-admin-about")).toContainText(about);
  }
});

test("the command that reaches a machine says what to type", async ({ page }) => {
  await page.goto("/admin/hosts");
  await page.getByRole("button", { name: "Add host" }).click();
  const add = page.getByRole("dialog", { name: "Add host" });
  await expect(add.getByRole("textbox", { name: /^Command to reach/ })).toHaveAccessibleDescription(
    /before a command to run it there/,
  );
  await add.getByRole("radio", { name: /^Plain SSH/ }).check();
  await expect(add.getByRole("textbox", { name: "Command that starts the agent" })).toHaveAccessibleDescription(
    /claude-agent-acp/,
  );
});

test("a field that can't be used says why", async ({ page }) => {
  await page.goto("/admin/hosts");
  await page.getByRole("button", { name: "Add host" }).click();
  const add = page.getByRole("dialog", { name: "Add host" });
  const name = add.getByRole("textbox", { name: "Name" });
  await name.fill("my box");
  await expect(name).toHaveAccessibleDescription(/Use only lowercase letters, digits and dashes/);
  const reach = add.getByRole("textbox", { name: /^Command to reach/ });
  await reach.fill('ssh "box');
  await expect(reach).toHaveAccessibleDescription(/A quote isn't closed/);
  await reach.fill('ssh "box"');
  await expect(reach).not.toHaveAccessibleDescription(/A quote isn't closed/);
});
