import { expect, test } from "@playwright/test";

// Admin says what its pages are for and what to enter (task 541).

/** Admin's pages, each with words of what it says. */
const ADMIN_PAGES = [
  ["overview", "what works"],
  ["instructions", "the skills they can use"],
  ["roles", "instructions, tools and model"],
  ["agent-clis", "what a new space starts with"],
  ["reporting", "writes them in the background"],
  ["sharing", "What's copied to your other machines"],
  ["tasks", "run by themselves"],
  ["workflows", "a set of steps"],
  ["hosts", "Your other machines"],
  ["links", "until you allow it"],
  ["general", "your password"],
  ["appearance", "remembered by this browser"],
  ["notifications", "Alerts on your phone or computer"],
  ["shortcuts", "Keys for getting around"],
] as const;

test("each page says what it is for, under its title", async ({ page }) => {
  for (const [id, about] of ADMIN_PAGES) {
    await page.goto(`/admin/${id}`);
    await expect(page.locator(".ms-admin-about")).toContainText(about);
  }
});

test("the command that reaches a machine says what to type", async ({ page }) => {
  await page.goto("/admin/hosts");
  await page.getByRole("button", { name: "Add machine" }).click();
  const add = page.getByRole("dialog", { name: "Add machine" });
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
  await page.getByRole("button", { name: "Add machine" }).click();
  const add = page.getByRole("dialog", { name: "Add machine" });
  const name = add.getByRole("textbox", { name: "Name" });
  await name.fill("my box");
  await expect(name).toHaveAccessibleDescription(/Use only lowercase letters, digits and dashes/);
  const reach = add.getByRole("textbox", { name: /^Command to reach/ });
  await reach.fill('ssh "box');
  await expect(reach).toHaveAccessibleDescription(/A quote isn't closed/);
  await reach.fill('ssh "box"');
  await expect(reach).not.toHaveAccessibleDescription(/A quote isn't closed/);
});
