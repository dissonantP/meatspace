import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

// Admin › General's allowed folders: add a folder by typing a path or by browsing from home (task 246).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fixture folder of the server playwright.config.ts starts");

test.afterEach(async ({ request }) => {
  await request.put("/api/settings/allowed-folders", { data: { folders: [] } });
});

async function open(page: import("@playwright/test").Page) {
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "Admin" }).click();
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("button", { name: "General" }).click();
}

test("a typed path is added; a missing or relative one says why", async ({ page }, info) => {
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  const dir = join(projectsFixture, "..", "allowed-typed");
  mkdirSync(dir, { recursive: true });
  await open(page);
  const field = page.getByLabel("Add folder");

  await field.fill(join(dir, "missing"));
  await field.press("Enter");
  await expect(page.getByText(/not an existing folder/)).toBeVisible();
  await shot("1-missing");

  await field.fill("relative/dir");
  await field.press("Enter");
  await expect(page.getByText(/not an absolute path/)).toBeVisible();

  await field.fill(dir);
  await field.press("Enter");
  await expect(page.getByRole("button", { name: dir })).toBeVisible();
  await expect(page.getByText(/not an absolute path/)).toHaveCount(0);
  await shot("2-added");
});

test("the picker browses from home, outside the allowed folders, and adds the chosen folder", async ({
  page,
  request,
}, info) => {
  await open(page);
  await page.getByRole("region", { name: "Allowed folders" }).getByRole("button", { name: "Browse…" }).click();
  const dialog = page.getByRole("dialog", { name: "Pick a folder" });
  // It opens in the home folder, not at the allowed roots.
  await expect(dialog.getByRole("navigation", { name: "Folder path" })).toContainText("Home");
  const first = dialog.getByRole("button", { name: /^Expand / }).first();
  await expect(first).toBeVisible();
  const name = (await first.getAttribute("aria-label"))?.replace("Expand ", "") ?? "";
  await dialog.getByRole("button", { name, exact: true }).click();
  await page.screenshot({ path: info.outputPath("3-picker.png") });
  await dialog.getByRole("button", { name: `Choose ${name}`, exact: true }).click();
  await expect(dialog).toHaveCount(0);
  const { folders } = await (await request.get("/api/settings/allowed-folders")).json();
  expect(folders).toHaveLength(1);
  expect(folders[0]).toMatch(new RegExp(`/${name}$`));
});

test("the picker's listing is refused outside the home folder, and the agents' listing stays restricted", async ({
  request,
}) => {
  expect((await request.get("/api/settings/allowed-folders/browse?path=/etc")).status()).toBe(400);
  expect((await request.get("/api/agents/hosts/local/folders?path=/etc")).status()).toBe(400);
});
