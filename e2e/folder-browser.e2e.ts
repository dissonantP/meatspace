import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { projectsFixture as projects } from "../playwright.config";

// The server's own fixture root (MEATSPACE_PROJECTS in playwright.config.ts), so not an external server.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fixture folder of the server playwright.config.ts starts");

const outside = join(dirname(projects), "outside");

/** projects/{meatspace/{server,web},miniprint,.hidden}, symlinks out of it, and a folder beside it. */
test.beforeAll(() => {
  for (const dir of ["meatspace/server", "meatspace/web", "miniprint", ".hidden"]) {
    mkdirSync(join(projects, dir), { recursive: true });
  }
  mkdirSync(join(outside, "secret"), { recursive: true });
  for (const [target, link] of [
    ["/etc", "etc-link"],
    [outside, "outside-link"],
  ]) {
    try {
      symlinkSync(target, join(projects, link));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
});

test("folder browser: expand, go up by the breadcrumb, choose", async ({ page }, info) => {
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  await page.getByRole("button", { name: "Open folder browser" }).click();
  const dialog = page.getByRole("dialog", { name: "Pick a folder" });
  const crumbs = dialog.getByRole("navigation", { name: "Folder path" });
  const tree = dialog.locator(".ms-tree");
  await expect(dialog.getByRole("button", { name: "Choose" })).toBeDisabled();
  await expect(dialog.getByRole("button", { name: "Expand projects" })).toBeVisible();
  await shot("1-roots");

  await dialog.getByRole("button", { name: "Expand projects" }).click();
  // Hidden folders and symlinks aren't listed.
  await expect(dialog.getByRole("button", { name: /^Expand (meatspace|miniprint)$/ })).toHaveCount(2);
  await expect(tree).not.toContainText(".hidden");
  await expect(tree).not.toContainText("link");

  await dialog.getByRole("button", { name: "Expand meatspace", exact: true }).click();
  await dialog.getByRole("button", { name: "Expand web" }).click();
  await expect(dialog.getByText("No folders")).toBeVisible();
  await dialog.getByRole("button", { name: "web", exact: true }).click();
  await expect(crumbs).toHaveText(/local\s*\/\s*projects\s*\/\s*meatspace\s*\/\s*web/);
  await shot("2-expanded");

  await crumbs.getByRole("button", { name: "meatspace" }).click();
  await expect(crumbs).toHaveText(/local\s*\/\s*projects\s*\/\s*meatspace$/);
  await expect(tree.getByRole("button", { name: "Expand server" })).toBeVisible();
  await expect(tree).not.toContainText("miniprint");
  await shot("3-up");

  await dialog.getByRole("button", { name: "Choose meatspace", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText(`Chosen: ${projects}/meatspace`, { exact: true })).toBeVisible();

  // Opens fresh at the roots; the host crumb goes back there and nothing is picked.
  await page.getByRole("button", { name: "Open folder browser" }).click();
  await expect(dialog.getByRole("button", { name: "Choose" })).toBeDisabled();
  await dialog.getByRole("button", { name: "projects", exact: true }).click();
  await crumbs.getByRole("button", { name: "local" }).click();
  await expect(dialog.getByRole("button", { name: "Choose" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText(`Chosen: ${projects}/meatspace`, { exact: true })).toBeVisible();
});

test("folders API: lists within the roots, refuses outside them", async ({ request }) => {
  const list = (path?: string, host = "local") =>
    request.get(`/api/agents/hosts/${host}/folders`, { params: path === undefined ? {} : { path } });

  const roots = await list();
  expect(roots.status()).toBe(200);
  expect((await roots.json()).folders).toContain(projects);

  const listing = await list(`${projects}/meatspace/../meatspace`);
  expect(listing.status()).toBe(200);
  expect(await listing.json()).toEqual({
    root: projects,
    path: `${projects}/meatspace`,
    folders: [`${projects}/meatspace/server`, `${projects}/meatspace/web`],
  });

  for (const path of [
    `${projects}/..`,
    `${projects}/meatspace/../..`,
    `${projects}/../outside`,
    outside,
    `${projects}/etc-link`,
    `${projects}/outside-link`,
    `${projects}/outside-link/secret`,
    "/etc",
    "/",
    `${projects}/missing`,
    "meatspace",
  ]) {
    const res = await list(path);
    expect(res.status(), path).toBe(400);
    expect(JSON.stringify(await res.json()), path).not.toContain("secret");
  }
  expect((await list(projects, "nowhere")).status()).toBe(404);
});
