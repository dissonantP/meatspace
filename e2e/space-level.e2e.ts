import { expect, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// A space on another machine can have a level of its own (task 510).

test("the user gives one space full access, finds it from its machine, and takes it back", async ({ page }, info) => {
  const name = `Own level ${info.project.name} ${Date.now().toString(36).slice(-4)}`;
  const settings = { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } };
  const made = await page.request.post("/api/spaces", { data: { name, settings } });
  expect(made.ok()).toBe(true);
  const { id } = (await made.json()) as { id: string };
  const own = async () =>
    ((await (await page.request.get("/api/space-levels")).json()) as { spaceId: string; level: string }[]).find(
      (l) => l.spaceId === id,
    )?.level;

  await page.goto(`/s/${id}/chat`);
  const header = page.getByRole("region", { name }).locator("header");
  await header.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: /settings/i }).click();
  const dialog = page.getByRole("dialog", { name });
  const field = dialog.getByRole("group", { name: "What its agent can do" });
  await expect(field.getByRole("radio", { name: new RegExp(`^Same as ${FAKE_HOST}`) })).toBeChecked();
  await field.getByText("Full access", { exact: true }).click();
  await page.screenshot({ path: info.outputPath("confirm-level.png") });
  await page.getByRole("button", { name: "Give full access" }).click();
  await expect.poll(own).toBe("full");
  await field.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("space-level.png") });

  await page.goto("/admin/hosts");
  await page.getByRole("button", { name: FAKE_HOST, exact: true }).click();
  const list = page.getByRole("list", { name: "Spaces with their own level" });
  await expect(list.getByRole("link", { name })).toBeVisible();
  await list.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("host-level.png") });
  await list.getByRole("link", { name }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}`));

  await header.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: /settings/i }).click();
  await field.getByText(/^Same as/).click();
  await expect.poll(own).toBeUndefined();
});
