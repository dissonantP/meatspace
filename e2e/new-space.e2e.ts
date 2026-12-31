import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture as projects } from "../playwright.config";

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });

/** Opens the New space dialog from `name`'s row menu (New subspace), which presets it as the parent. */
async function newSubspaceFromRow(page: Page, name: string) {
  const row = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "New subspace" }).click();
}
const form = (page: Page) => page.getByRole("dialog", { name: "New space" });

/** On a phone the navigator takes turns with the open space; show it. */
async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

test("New space in the top bar: only a name, lands under Home and opens", async ({ page }, info) => {
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
  const dialog = form(page);
  await expect(dialog.getByRole("combobox", { name: "Parent" })).toHaveText("local");
  await expect(dialog.getByRole("combobox", { name: "Machine" })).toHaveText("local");
  await expect(dialog.getByRole("radio", { name: "Auto" })).toBeChecked();
  await page.screenshot({ path: info.outputPath("form.png") });

  // No name: the field is marked and nothing is made.
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveAttribute("aria-invalid", "true");

  const name = unique("Top bar");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("region", { name, exact: true }).getByRole("heading", { name })).toBeVisible();
  const tree = await (await page.request.get("/api/spaces")).json();
  expect(tree.children.map((c: { name: string }) => c.name)).toContain(name);
});

test("a navigator row's New subspace presets the parent to that space", async ({ page }) => {
  const parent = unique("Parent");
  const res = await page.request.post("/api/spaces", { data: { name: parent } });
  const { id } = (await res.json()) as { id: string };
  await page.request.post("/api/spaces", { data: { name: unique("Child"), parentId: id } });

  await page.goto("/");
  await showNavigator(page);
  await newSubspaceFromRow(page, parent);
  await expect(form(page).getByRole("combobox", { name: "Parent" })).toHaveText(new RegExp(parent));
});

test("Existing folder is picked in the folder browser", async ({ page }) => {
  test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fixture folder of the server playwright.config.ts starts");
  mkdirSync(join(projects, "existing-folder-with-a-name-long-enough-to-overflow-the-field"), { recursive: true });
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
  const dialog = form(page);
  const name = unique("Existing");
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByText("Existing folder").click();

  // No folder chosen yet: marked, nothing made.
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog.getByRole("textbox", { name: "Folder" })).toHaveAttribute("aria-invalid", "true");

  await dialog.getByRole("button", { name: "Browse…" }).click();
  const browser = page.getByRole("dialog", { name: "Pick a folder" });
  await browser.getByRole("button", { name: "Expand projects" }).click();
  await browser
    .getByRole("button", { name: "existing-folder-with-a-name-long-enough-to-overflow-the-field", exact: true })
    .click();
  await browser
    .getByRole("button", { name: "Choose existing-folder-with-a-name-long-enough-to-overflow-the-field" })
    .click();
  const folder = dialog.getByRole("textbox", { name: "Folder" });
  await expect(folder).toHaveValue(/existing-folder-with-a-name-long-enough-to-overflow-the-field$/);
  // A long path shows its end, the folder's own name.
  await expect.poll(() => folder.evaluate((el) => el.scrollWidth > el.clientWidth && el.scrollLeft > 0)).toBe(true);

  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  const tree = await (await page.request.get("/api/spaces")).json();
  const made = tree.children.find((c: { name: string }) => c.name === name);
  expect(made.settings.folder).toEqual({
    kind: "existing",
    path: expect.stringMatching(/existing-folder-with-a-name-long-enough-to-overflow-the-field$/),
  });
});
