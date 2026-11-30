import { mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

// QA flows for task 171 beyond e2e/site-folder-browse.e2e.ts: folder names that need escaping, a
// space folder with no subfolders, closing the picker without choosing, the choice kept after a
// reload, Create site's picker, at desktop and phone widths.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A space with its own folder, holding `files` (a name ending in / is an empty folder). */
async function space(page: Page, files: string[]) {
  const path = join(projectsFixture, unique("qa browse"));
  mkdirSync(path, { recursive: true });
  for (const file of files) {
    if (file.endsWith("/")) mkdirSync(join(path, file), { recursive: true });
    else {
      mkdirSync(join(path, file, ".."), { recursive: true });
      writeFileSync(join(path, file), `<h1>${file}</h1>`);
    }
  }
  const name = unique("QA Browse");
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path } } },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { id: string }).id, name, path };
}

const siteField = (page: Page) => page.locator(".ms-field", { has: page.getByText("Site folder", { exact: true }) });
const picker = (page: Page) => page.getByRole("dialog", { name: "Pick a folder" });
/** Space settings, titled with the space's name. */
const settingsDialog = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true });
const savedSiteFolder = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { settings: { siteFolder?: string } }).settings
    .siteFolder;

async function openSettings(page: Page, id: string, name: string) {
  await page.goto(`/s/${id}/site`);
  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
}

// Each test sets its own viewport, so one project is enough.
test.beforeEach(() => test.skip(test.info().project.name !== "laptop", "sets its own desktop and phone viewports"));

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`171 qa: space settings Browse, names needing escaping, closing without choosing, kept after a reload (${viewport.width})`, async ({
    page,
  }, info) => {
    await page.setViewportSize(viewport);
    const { id, name, path } = await space(page, [
      "site/index.html",
      "my docs/x#y?z/index.html",
      "a&b/c%20d/index.html",
      "empty/",
    ]);
    expect((await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "pages" } })).status()).toBe(201);
    await openSettings(page, id, name);
    await expect(siteField(page).getByRole("textbox")).toHaveValue("pages");

    // Closing the picker without choosing changes nothing.
    await siteField(page).getByRole("button", { name: "Browse…" }).click();
    await expect(picker(page)).toBeVisible();
    await picker(page).getByRole("button", { name: "Cancel" }).click();
    await expect(picker(page)).toHaveCount(0);
    await expect(siteField(page).getByRole("textbox")).toHaveValue("pages");
    // Esc closes only the picker.
    await siteField(page).getByRole("button", { name: "Browse…" }).click();
    await expect(picker(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker(page)).toHaveCount(0);
    await expect(settingsDialog(page, name)).toBeVisible();
    await expect(siteField(page).getByRole("textbox")).toHaveValue("pages");

    await siteField(page).getByRole("button", { name: "Browse…" }).click();
    const dialog = picker(page);
    await expect(dialog.getByRole("navigation", { name: "Folder path" })).toHaveText(basename(path));
    await expect(dialog.getByRole("button", { name: "Choose" })).toBeDisabled();
    // The space's own folder can't be chosen, even when clicked.
    await dialog
      .getByRole("button", { name: basename(path), exact: true })
      .first()
      .click();
    await expect(dialog.getByRole("button", { name: /^Choose/ })).toBeDisabled();
    // An empty folder lists nothing but can be chosen.
    await dialog.getByRole("button", { name: "Expand empty" }).click();
    await dialog.getByRole("button", { name: "empty", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "Choose empty" })).toBeEnabled();
    // Names that need escaping in a URL list and are chosen as they are.
    await dialog.getByRole("button", { name: "Expand my docs" }).click();
    await dialog.getByRole("button", { name: "x#y?z", exact: true }).click();
    await page.screenshot({ path: info.outputPath(`settings-picker-${viewport.width}.png`) });
    const choose = dialog.getByRole("button", { name: "Choose x#y?z" });
    const box = await choose.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= viewport.width && box.y + box.height <= viewport.height).toBe(
      true,
    );
    await choose.click();
    await expect(picker(page)).toHaveCount(0);
    await expect(settingsDialog(page, name)).toBeVisible();
    await expect(siteField(page).getByRole("textbox")).toHaveValue("my docs/x#y?z");
    await page.screenshot({ path: info.outputPath(`settings-chosen-${viewport.width}.png`) });
    await expect.poll(() => savedSiteFolder(page, id)).toBe("my docs/x#y?z");

    // Kept after a reload; Browse again, into a folder with a % in its name.
    await page.reload();
    await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await expect(siteField(page).getByRole("textbox")).toHaveValue("my docs/x#y?z");
    await siteField(page).getByRole("button", { name: "Browse…" }).click();
    await picker(page).getByRole("button", { name: "Expand a&b" }).click();
    await picker(page).getByRole("button", { name: "c%20d", exact: true }).click();
    await picker(page).getByRole("button", { name: "Choose c%20d" }).click();
    await expect(siteField(page).getByRole("textbox")).toHaveValue("a&b/c%20d");
    await expect.poll(() => savedSiteFolder(page, id)).toBe("a&b/c%20d");
    await page.keyboard.press("Escape");
    await expect(
      page.frameLocator("iframe.ms-site-frame").getByRole("heading", { name: "a&b/c%20d/index.html" }),
    ).toBeVisible();
  });

  test(`171 qa: Create site's Browse: a space folder with no subfolders but site/, a nested pick, typing on, created there (${viewport.width})`, async ({
    page,
  }, info) => {
    await page.setViewportSize(viewport);
    const { id } = await space(page, ["site/index.html", "web/public/"]);
    await page.goto(`/s/${id}/site`);
    await page.getByRole("button", { name: "Create site" }).click();
    const create = page.getByRole("dialog", { name: "Create site" });
    await expect(create).toBeVisible();

    // Closing the picker keeps what was there.
    const field = siteField(page).getByRole("textbox");
    const before = await field.inputValue();
    await siteField(page).getByRole("button", { name: "Browse…" }).click();
    await picker(page).getByRole("button", { name: "Cancel" }).click();
    await expect(field).toHaveValue(before);

    await siteField(page).getByRole("button", { name: "Browse…" }).click();
    await picker(page).getByRole("button", { name: "Expand web" }).click();
    await picker(page).getByRole("button", { name: "public", exact: true }).click();
    await page.screenshot({ path: info.outputPath(`create-picker-${viewport.width}.png`) });
    await picker(page).getByRole("button", { name: "Choose public" }).click();
    await expect(field).toHaveValue("web/public");
    await expect(create.getByText("A folder named web/public already exists")).toBeVisible();
    await expect(create.getByRole("button", { name: "Create site" })).toBeDisabled();
    await page.screenshot({ path: info.outputPath(`create-chosen-${viewport.width}.png`) });

    await field.fill("web/public/site");
    await expect(create.getByRole("button", { name: "Create site" })).toBeEnabled();
    await create.getByRole("button", { name: "Create site" }).click();
    await expect(create).toHaveCount(0);
    expect(await savedSiteFolder(page, id)).toBe("web/public/site");
  });
}
