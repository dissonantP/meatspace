import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

// Tasks 149 to 151: a space's site in its Site tab, Create site, its permalink and Files › Site.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A space with its own folder, holding `files`. */
async function space(page: Page, files: Record<string, string> = {}) {
  const path = join(projectsFixture, unique("site"));
  mkdirSync(path, { recursive: true });
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(path, file, ".."), { recursive: true });
    writeFileSync(join(path, file), body);
  }
  const res = await page.request.post("/api/spaces", {
    data: { name: unique("Site"), settings: { folder: { kind: "existing", path } } },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { id: string }).id, path };
}

const frame = (page: Page) => page.frameLocator("iframe.ms-site-frame");

test("Create site makes the site folder, and the site shows inline under its permalink", async ({ page }) => {
  const { id, path } = await space(page);
  await page.goto(`/s/${id}/site`);
  await expect(page.getByText("No site")).toBeVisible();
  await page.getByRole("button", { name: "Create site" }).click();
  await expect(page.getByRole("link", { name: `/site/${id}/` })).toBeVisible();
  await expect(frame(page).getByRole("heading")).toBeVisible();
  expect(existsSync(join(path, "site/index.html"))).toBe(true);
});

test("an existing site folder isn't overwritten: Create site asks for another until it's free", async ({ page }) => {
  const { id, path } = await space(page, { "site/index.html": "<p>mine</p>" });
  await page.goto(`/s/${id}/site`);
  await page.getByRole("button", { name: "Create site" }).click();
  const dialog = page.getByRole("dialog", { name: "Create site" });
  await expect(dialog.getByText("A folder named site already exists")).toBeVisible();
  const create = dialog.getByRole("button", { name: "Create site" });
  await expect(create).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Site folder" }).fill("web");
  await expect(create).toBeEnabled();
  await create.click();
  await expect(page.getByRole("link", { name: `/site/${id}/` })).toBeVisible();
  expect(readFileSync(join(path, "site/index.html"), "utf8")).toBe("<p>mine</p>");
  expect(existsSync(join(path, "web/index.html"))).toBe(true);
});

test("sub-pages and handlers work in the site; reload shows the agent's changes", async ({ page }) => {
  const { id, path } = await space(page);
  await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } });
  writeFileSync(
    join(path, "site/index.html"),
    `<a href="more.html">More</a><button onclick="fetch('handlers/save',{method:'POST',body:'saved'}).then(r=>r.json()).then(j=>document.body.append(j.text))">Save</button>`,
  );
  writeFileSync(join(path, "site/more.html"), "<h1>More</h1>");
  mkdirSync(join(path, "site/handlers"));
  writeFileSync(
    join(path, "site/handlers/save.js"),
    `export default async ({ request, files }) => { await files.write("out.txt", await request.text()); return { text: await files.read("out.txt") }; };`,
  );
  await page.goto(`/s/${id}/site`);
  await frame(page).getByRole("button", { name: "Save" }).click();
  await expect(frame(page).getByText("saved")).toBeVisible();
  expect(readFileSync(join(path, "out.txt"), "utf8")).toBe("saved");
  await frame(page).getByRole("link", { name: "More" }).click();
  await expect(frame(page).getByRole("heading", { name: "More" })).toBeVisible();
  writeFileSync(join(path, "site/more.html"), "<h1>Changed</h1>");
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(frame(page).getByRole("heading", { name: "Changed" })).toBeVisible();
});

test("open full screen opens the permalink in its own tab; logged out it asks for the login", async ({
  page,
  browser,
}) => {
  const { id } = await space(page);
  await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } });
  await page.goto(`/s/${id}/site`);
  const [tab] = await Promise.all([
    page.context().waitForEvent("page"),
    page.getByRole("button", { name: "Open full screen" }).click(),
  ]);
  await expect(tab).toHaveURL(new RegExp(`/site/${id}/$`));
  await expect(tab.getByRole("heading")).toBeVisible();
  const fresh = await browser.newPage({ storageState: { cookies: [], origins: [] } });
  await fresh.goto(new URL(`/site/${id}/`, page.url()).href);
  await fresh.getByLabel("Password").fill(process.env.MEATSPACE_E2E_PASSWORD as string);
  await fresh.getByRole("button", { name: "Log in" }).click();
  await expect(fresh.getByRole("heading")).toBeVisible();
  await expect(fresh).toHaveURL(new RegExp(`/site/${id}/$`));
  await fresh.close();
});

test("Files › Site shows the site folder", async ({ page }) => {
  const { id } = await space(page, { "notes.txt": "x" });
  await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } });
  await page.goto(`/s/${id}/files/site`);
  const tree = page.getByRole("navigation", { name: "Files" });
  await expect(tree.getByText("index.html")).toBeVisible();
  await expect(tree.getByText("notes.txt")).toHaveCount(0);
});
