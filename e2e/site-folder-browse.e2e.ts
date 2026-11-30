import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

// Task 171: the site folder's Browse, a folder browser rooted at the space's folder.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A space with its own folder, holding `files`. */
async function space(page: Page, files: Record<string, string>) {
  const path = join(projectsFixture, unique("browse"));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(path, file, ".."), { recursive: true });
    writeFileSync(join(path, file), body);
  }
  // Not listed, like on a host: hidden folders and symlinks.
  mkdirSync(join(path, ".hidden"));
  symlinkSync(projectsFixture, join(path, "link"));
  const name = unique("Browse");
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path } } },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { id: string }).id, name, path };
}

const siteField = (page: Page) => page.locator(".ms-field", { has: page.getByText("Site folder", { exact: true }) });
const picker = (page: Page) => page.getByRole("dialog", { name: "Pick a folder" });

test("space settings: Browse starts in the space's folder, which can't itself be chosen; a subfolder repoints the site", async ({
  page,
}, info) => {
  const { id, name, path } = await space(page, {
    "site/index.html": "<h1>Site</h1>",
    "docs/web/index.html": "<h1>Web</h1>",
  });
  expect((await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "pages" } })).status()).toBe(201);
  await page.goto(`/s/${id}/site`);
  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await siteField(page).getByRole("button", { name: "Browse…" }).click();

  const dialog = picker(page);
  const crumbs = dialog.getByRole("navigation", { name: "Folder path" });
  await expect(crumbs).toHaveText(basename(path));
  await expect(dialog.getByRole("button", { name: "Choose" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: /^Expand / })).toHaveCount(3);
  await expect(dialog.locator(".ms-tree")).not.toContainText(".hidden");
  await expect(dialog.locator(".ms-tree")).not.toContainText("link");
  await dialog.getByRole("button", { name: "Expand docs" }).click();
  await dialog.getByRole("button", { name: "web", exact: true }).click();
  await expect(crumbs).toHaveText(new RegExp(`^${basename(path)}\\s*/\\s*docs\\s*/\\s*web$`));
  await page.screenshot({ path: info.outputPath("browse.png") });
  await dialog.getByRole("button", { name: "Choose web" }).click();

  await expect(siteField(page).getByRole("textbox")).toHaveValue("docs/web");
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { settings: { siteFolder?: string } }).settings
          .siteFolder,
    )
    .toBe("docs/web");
  await page.keyboard.press("Escape");
  await expect(page.frameLocator("iframe.ms-site-frame").getByRole("heading", { name: "Web" })).toBeVisible();
});

test("Create site, with site/ taken: Browse picks a folder, typing goes on from there", async ({ page }) => {
  const { id } = await space(page, { "site/index.html": "<p>mine</p>", "docs/readme.md": "hi" });
  await page.goto(`/s/${id}/site`);
  await page.getByRole("button", { name: "Create site" }).click();
  const create = page.getByRole("dialog", { name: "Create site" });
  await siteField(page).getByRole("button", { name: "Browse…" }).click();
  await picker(page).getByRole("button", { name: "docs", exact: true }).click();
  await picker(page).getByRole("button", { name: "Choose docs" }).click();
  await expect(picker(page)).toHaveCount(0);
  const field = siteField(page).getByRole("textbox");
  await expect(field).toHaveValue("docs");
  await expect(create.getByText("A folder named docs already exists")).toBeVisible();
  await field.fill("docs/site");
  await create.getByRole("button", { name: "Create site" }).click();
  await expect(page.getByRole("link", { name: `/site/${id}/` })).toBeVisible();
});
