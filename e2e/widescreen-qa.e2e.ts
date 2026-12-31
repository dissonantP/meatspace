import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FAKE_HOST, projectsFixture } from "../playwright.config";
import { unpinAll } from "./pins";

// QA for tasks 180 (layout on very wide screens) and 183 (Rename and Settings only in the space's ⋯).
// Runs on the laptop project at 1440x900, 2560x1080 and 3440x1440, and on the phone project at 390x844.

test.afterEach(({ page }) => unpinAll(page));

test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const SIZES = {
  laptop: [
    { width: 1440, height: 900 },
    { width: 2560, height: 1080 },
    { width: 3440, height: 1440 },
  ],
  phone: [{ width: 390, height: 844 }],
} as Record<string, { width: number; height: number }[]>;

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const box = async (l: Locator) => (await l.boundingBox()) as { x: number; y: number; width: number; height: number };

/** A repo-like folder of its own (never the whole temp folder) as an Existing folder space. */
async function repoSpace(page: Page) {
  const repo = join(projectsFixture, unique("wide"));
  for (const [path, text] of Object.entries({
    "README.md": "# Readme\n\nShort.\n",
    "docs/SPEC.md": "# Spec\n\nThe dock is a bar.\n",
    "src/App.tsx": "export {}\n",
    "package.json": "{}\n",
  })) {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const name = unique("Wide");
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path: repo } } },
  });
  expect(res.ok()).toBe(true);
  return { id: ((await res.json()) as { id: string }).id, name };
}

/** A space on the fake host (which echoes prompts), in a temp folder of its own. */
async function chatSpace(page: Page) {
  const folder = mkdtempSync(join(tmpdir(), "wide-chat-"));
  const name = unique("Chat");
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: folder } } },
  });
  expect(res.ok()).toBe(true);
  return { id: ((await res.json()) as { id: string }).id, name };
}

async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

/** Nothing on the page is wider than the window. */
const noSidewaysScroll = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

for (const project of Object.keys(SIZES))
  for (const size of SIZES[project] ?? []) {
    test.describe(`${project} ${size.width}x${size.height}`, () => {
      test.beforeEach(async ({ page }, info) => {
        test.skip(info.project.name !== project, "sizes are per project");
        await page.setViewportSize(size);
      });

      test("Files opens on All with the picker heading the tree; an open file stays a column wide", async ({
        page,
      }, info) => {
        const { id } = await repoSpace(page);
        await page.goto(`/s/${id}/files`);
        await expect(page.getByRole("radio", { name: "All" })).toBeChecked();
        // Plain Files, from the tab strip, opens on All too.
        await page.goto(`/s/${id}`);
        await page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Files" }).click();
        await expect(page.getByRole("radio", { name: "All" })).toBeChecked();
        const picker = page.getByRole("radiogroup", { name: "Files" });
        const readme = page.getByRole("button", { name: "README.md", exact: true });
        await expect(readme).toBeVisible();
        const [p, r, tabs] = [
          await box(picker),
          await box(readme),
          await box(page.getByRole("tablist", { name: "Space" })),
        ];
        // The picker sits at the tree's left, above it, not out at the far edge.
        expect(Math.abs(p.x - tabs.x)).toBeLessThan(40);
        expect(p.y).toBeLessThan(r.y);
        expect(p.x + p.width).toBeLessThan(Math.min(size.width, 700));
        await page.screenshot({ path: info.outputPath("files-all.png") });

        await page.getByRole("button", { name: "package.json", exact: true }).click();
        await expect(page.locator(".ms-code .ProseMirror")).toContainText("{}");
        const text = await box(page.locator(".ms-code .ProseMirror"));
        // A short file's box is readable, not stretched across the whole window.
        expect(text.width).toBeLessThan(1000);
        expect(text.width).toBeGreaterThan(Math.min(size.width - 100, 280));
        await noSidewaysScroll(page);
        await page.screenshot({ path: info.outputPath("files-all-open.png") });
        // The picker still heads the files with one open.
        await expect(picker).toBeVisible();
        expect((await box(picker)).x + (await box(picker)).width).toBeLessThan(Math.min(size.width, 700));
        // Reload keeps the open file.
        await page.reload();
        await expect(page.locator(".ms-code .ProseMirror")).toContainText("{}");
        await expect(page.getByRole("radio", { name: "All" })).toBeChecked();

        // A markdown file in All opens as a doc, in Docs.
        if (await page.getByRole("button", { name: "All files" }).isVisible())
          await page.getByRole("button", { name: "All files" }).click();
        await page.getByRole("button", { name: "README.md", exact: true }).click();
        await expect(page.getByRole("radio", { name: "Docs" })).toBeChecked();
        await expect(page.locator(".ms-doc .ProseMirror")).toContainText("Short.");
        await noSidewaysScroll(page);
        await page.screenshot({ path: info.outputPath("files-docs.png") });
      });

      test("chat sits under the tabs at a readable width", async ({ page }, info) => {
        const { id } = await chatSpace(page);
        await page.goto(`/s/${id}`);
        const chat = page.getByRole("tabpanel", { name: "Chat" });
        await expect(chat.getByRole("textbox", { name: "Message" })).toBeVisible();
        const long = `A long message ${"that wraps across the column ".repeat(20)}end.`;
        for (const text of ["hi", long]) {
          expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
          await expect(chat.locator(".ms-chat-agent").last()).toContainText(text.slice(0, 10));
        }
        const tabs = await box(page.getByRole("tablist", { name: "Space" }));
        const column = await box(chat.locator(".ms-chat-column"));
        // The message box (its attach button, then the text), not just the text in it.
        const composer = await box(chat.locator(".ms-message-box"));
        // Left-anchored under the tabs, the composer in line with the messages.
        expect(Math.abs(column.x - tabs.x)).toBeLessThan(40);
        expect(Math.abs(composer.x - column.x)).toBeLessThan(40);
        // The text keeps a reading width, well short of a wide window, however wide the column is.
        const reply = await box(chat.locator(".ms-chat-agent").last());
        expect(reply.width).toBeLessThan(1000);
        await noSidewaysScroll(page);
        await page.screenshot({ path: info.outputPath("chat.png") });
      });

      test("New space follows the pins; navigator mode labels fit", async ({ page }, info) => {
        // The pins are the server's, and other files running alongside remove all of them: this page gets its own.
        await page.route("**/api/settings/pins", (r) =>
          r.fulfill({ json: { pins: [{ space: "home", tab: "chat" }] } }),
        );
        await page.goto("/s/home");
        const pins = page.locator(".ms-pins");
        await expect(pins.getByRole("button", { name: "local, Chat", exact: true })).toBeVisible();
        // Once the strip has laid out its pins: New space right after the last.
        const gap = async () => {
          const plus = await box(page.getByRole("button", { name: "New space", exact: true }).first());
          const d = await box(pins);
          return plus.x - (d.x + d.width);
        };
        await expect
          .poll(async () => {
            const g = await gap();
            return g >= -1 && g < 24;
          })
          .toBe(true);
        await showNavigator(page);
        const nav = page.getByRole("complementary", { name: "Navigator" });
        for (const mode of ["Folders", "Pinned"]) {
          const radio = nav.locator(".ms-seg").getByTitle(mode, { exact: true });
          await expect(radio).toBeVisible();
          const fits = await radio.evaluate((label) => {
            const text = label.querySelector(".ms-seg-label") as HTMLElement;
            return label.scrollWidth <= label.clientWidth + 1 && text.scrollWidth <= text.clientWidth + 1;
          });
          expect(fits, mode).toBe(true);
          await radio.click();
          await page.screenshot({ path: info.outputPath(`navigator-${mode}.png`) });
        }
      });

      test("audit: screenshots of every tab and Admin section", async ({ page }, info) => {
        const { id } = await repoSpace(page);
        for (const tab of ["chat", "files", "site", "terminals", "tasks", "subspaces", "summary"]) {
          await page.goto(`/s/${id}/${tab}`);
          await page.waitForTimeout(800);
          await noSidewaysScroll(page);
          await page.screenshot({ path: info.outputPath(`tab-${tab}.png`) });
        }
        for (const section of [
          "tasks",
          "roles",
          "instructions",
          "hosts",
          "reporting",
          "notifications",
          "agent-clis",
          "spaces-folder",
          "account",
          "app",
        ]) {
          await page.goto(`/admin/${section}`);
          await page.waitForTimeout(800);
          await noSidewaysScroll(page);
          await page.screenshot({ path: info.outputPath(`admin-${section}.png`) });
        }
      });
    });
  }

// Task 183: Rename and Settings live only in the space's ⋯.
test.describe("183 the space's ⋯ menu", () => {
  test.beforeEach(async ({ page }, info) => {
    test.skip(!["laptop", "phone"].includes(info.project.name), "one desktop, one phone");
    await page.setViewportSize(SIZES[info.project.name]?.[0] ?? { width: 1440, height: 900 });
  });

  const more = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
  async function openMenu(where: Locator) {
    await where.getByRole("button", { name: "More" }).first().click();
    return where.page().getByRole("menu");
  }
  const nameOf = async (page: Page, id: string) =>
    ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { name: string }).name;

  test("no settings icon by the title; ⋯ has Rename and Settings, Home too (without Move and Delete)", async ({
    page,
  }, info) => {
    const name = unique("Menu");
    const id = ((await (await page.request.post("/api/spaces", { data: { name } })).json()) as { id: string }).id;
    await page.goto(`/s/${id}`);
    const view = more(page, name);
    await expect(view.getByRole("heading", { name })).toBeVisible();
    await expect(page.getByRole("button", { name: /settings/i })).toHaveCount(0);
    const menu = await openMenu(view);
    const items = await menu.getByRole("menuitem").allInnerTexts();
    expect(items.map((t) => t.trim())).toEqual(
      expect.arrayContaining(["New subspace", "Rename", "Settings", "Move to…", "Delete"]),
    );
    await page.screenshot({ path: info.outputPath("menu.png") });
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await expect(page.getByRole("dialog", { name })).toBeVisible();
    await page.keyboard.press("Escape");

    await page.goto("/s/home");
    const home = more(page, "local");
    await expect(home.getByRole("button", { name: /settings/i })).toHaveCount(0);
    const homeMenu = await openMenu(home);
    const homeItems = (await homeMenu.getByRole("menuitem").allInnerTexts()).map((t) => t.trim());
    expect(homeItems).toEqual(expect.arrayContaining(["New subspace", "Rename", "Settings"]));
    expect(homeItems).not.toContain("Delete");
    expect(homeItems).not.toContain("Move to…");
    await page.screenshot({ path: info.outputPath("home-menu.png") });
  });

  test("Rename: Enter saves and survives a reload, Cancel and Escape keep it, an empty name can't be saved", async ({
    page,
  }, info) => {
    const name = unique("Ren");
    const id = ((await (await page.request.post("/api/spaces", { data: { name } })).json()) as { id: string }).id;
    await page.goto(`/s/${id}`);
    await (await openMenu(more(page, name))).getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog", { name: `Rename ${name}` });
    const field = dialog.getByRole("textbox", { name: "Name" });
    await expect(field).toBeFocused();
    await expect(field).toHaveValue(name);
    // The name is selected, so typing replaces it.
    const renamed = unique("Typed");
    await page.keyboard.type(renamed);
    await expect(field).toHaveValue(renamed);

    // Empty, or only spaces: marked, and neither the button nor Enter saves.
    for (const empty of ["", "   "]) {
      await field.fill(empty);
      await expect(field).toHaveAttribute("aria-invalid", "true");
      await expect(dialog.getByRole("button", { name: "Rename" })).toBeDisabled();
      await field.press("Enter");
      await expect(dialog).toBeVisible();
    }
    await page.screenshot({ path: info.outputPath("rename-empty.png") });
    expect(await nameOf(page, id)).toBe(name);

    // Surrounding spaces are trimmed; Enter saves.
    await field.fill(`  ${renamed}  `);
    await field.press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { name: renamed })).toBeVisible();
    expect(await nameOf(page, id)).toBe(renamed);
    await page.reload();
    await expect(page.getByRole("heading", { name: renamed })).toBeVisible();

    // Cancel and Escape leave the name alone.
    await (await openMenu(more(page, renamed))).getByRole("menuitem", { name: "Rename" }).click();
    const again = page.getByRole("dialog", { name: `Rename ${renamed}` });
    await again.getByRole("textbox", { name: "Name" }).fill("Not this");
    await again.getByRole("button", { name: "Cancel" }).click();
    await expect(again).toBeHidden();
    await (await openMenu(more(page, renamed))).getByRole("menuitem", { name: "Rename" }).click();
    await again.getByRole("textbox", { name: "Name" }).fill("Nor this");
    await page.keyboard.press("Escape");
    await expect(again).toBeHidden();
    expect(await nameOf(page, id)).toBe(renamed);
    await expect(page.getByRole("heading", { name: renamed })).toBeVisible();

    // From a navigator row's ⋯ as well.
    await showNavigator(page);
    const nav = page.getByRole("complementary", { name: "Navigator" });
    const row = nav.locator(".ms-row", { has: page.getByRole("button", { name: renamed, exact: true }) });
    await row.hover();
    await (await openMenu(row)).getByRole("menuitem", { name: "Rename" }).click();
    const fromRow = page.getByRole("dialog", { name: `Rename ${renamed}` });
    const third = unique("Row");
    await fromRow.getByRole("textbox", { name: "Name" }).fill(third);
    await fromRow.getByRole("button", { name: "Rename" }).click();
    await expect(fromRow).toBeHidden();
    await expect(nav.getByRole("button", { name: third, exact: true })).toBeVisible();
    expect(await nameOf(page, id)).toBe(third);
  });

  test("Home can be renamed, and back", async ({ page }) => {
    await page.goto("/s/home");
    const to = unique("Base");
    await (await openMenu(more(page, "local"))).getByRole("menuitem", { name: "Rename" }).click();
    const dialog = page.getByRole("dialog", { name: "Rename local" });
    await dialog.getByRole("textbox", { name: "Name" }).fill(to);
    await dialog.getByRole("textbox", { name: "Name" }).press("Enter");
    await expect(dialog).toBeHidden();
    await expect(page.getByRole("heading", { name: to })).toBeVisible();
    expect(await nameOf(page, "home")).toBe(to);
    await page.reload();
    await expect(page.getByRole("heading", { name: to })).toBeVisible();
    await (await openMenu(more(page, to))).getByRole("menuitem", { name: "Rename" }).click();
    const back = page.getByRole("dialog", { name: `Rename ${to}` });
    await back.getByRole("textbox", { name: "Name" }).fill("local");
    await back.getByRole("button", { name: "Rename" }).click();
    await expect(back).toBeHidden();
    expect(await nameOf(page, "home")).toBe("local");
  });
});
