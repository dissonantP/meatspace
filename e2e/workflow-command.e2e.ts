import { expect, type Page, test } from "@playwright/test";

/** A space on this machine, open on its Chat tab with no agent yet, and a workflow. */
async function setup(page: Page) {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const flow = `cmd-${tag}`;
  expect((await page.request.post("/api/flows", { data: { name: flow } })).status()).toBe(201);
  const created = await page.request.post("/api/spaces", { data: { name: `Command ${tag}` } });
  const { id } = (await created.json()) as { id: string };
  return { flow, id };
}

test("a workflow's description and switch are set in the Workflows tab, and / offers it", async ({ page }, info) => {
  const { flow, id } = await setup(page);
  await page.goto(`/s/${id}/tasks`);
  const list = page.getByRole("region", { name: "Run a workflow" });
  // Not one this space uses yet.
  await list.getByRole("button", { name: "All workflows" }).click();
  const row = list.locator(".ms-row").filter({ hasText: flow });
  await expect(row).toBeVisible();
  await expect(row.getByText("Only you start it", { exact: true })).toBeHidden();

  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name: `${flow} settings` });
  await dialog.getByRole("textbox", { name: "Description" }).fill("Use it for dinner");
  await dialog.getByRole("switch", { name: "An agent can start it by itself" }).uncheck();
  await page.screenshot({ path: info.outputPath("editor-settings.png") });
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  await expect(row.getByText("Only you start it", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("editor-manual.png") });

  await page.goto("/admin/workflows");
  await expect(
    page.locator(".ms-row").filter({ hasText: flow }).getByText("Only you start it", { exact: true }),
  ).toBeVisible();

  // Switched off or not, the user can type it.
  await page.goto(`/s/${id}`);
  await page.getByRole("tab", { name: "Chat" }).click();
  const chat = page.getByRole("tabpanel", { name: "Chat" });
  const box = chat.getByRole("textbox", { name: "Message" });
  await box.fill(`/${flow}`);
  const option = chat.getByRole("listbox", { name: "Commands and skills" }).getByRole("option");
  await expect(option).toHaveText([`/${flow}workflowUse it for dinner`]);
  await page.screenshot({ path: info.outputPath("editor-command.png") });
  await box.press("Tab");
  await expect(box).toHaveValue(`/${flow} `);
});
