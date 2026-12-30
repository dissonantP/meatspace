import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

// QA flows for tasks 117 (Files tab), 118 (doc editor) and 119 (doc actions), checked against the files on disk.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const tree = (page: Page) => page.getByRole("navigation", { name: "Docs" });
const treeRow = (page: Page, name: string) =>
  tree(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
const title = (page: Page) => page.getByRole("textbox", { name: "Doc name" });
const editor = (page: Page) => page.locator(".ms-doc .ProseMirror");
const back = (page: Page) => page.getByRole("button", { name: "All docs" });
/** On a phone (or a tablet beside the navigator) the tree and the page take turns. */
const toTree = async (page: Page) => {
  if (await back(page).isVisible()) await back(page).click();
  await expect(tree(page)).toBeVisible();
};

async function repoSpace(page: Page, files: Record<string, string>) {
  const repo = join(projectsFixture, unique("qa-repo"));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const res = await page.request.post("/api/spaces", {
    data: { name: unique("QA"), settings: { folder: { kind: "existing", path: repo } } },
  });
  expect(res.ok()).toBe(true);
  return { id: ((await res.json()) as { id: string }).id, repo };
}

const REPO = {
  "README.md": "# Readme\n\nHello.\n",
  "notes/Ideas.md": "Ideas here.\n",
  "notes/deep/Plan.md": "The plan.\n",
  "src/main.ts": "export {}\n",
  "package.json": "{}\n",
  ".gitignore": "dist\n",
  ".github/workflows/ci.yml": "on: push\n",
};

test("117: Docs lists the markdown in folders, a page opens (one pane at a time when narrow), All lists every file", async ({
  page,
}, info) => {
  const { id, repo } = await repoSpace(page, REPO);
  await page.goto(`/s/${id}/files/docs`);
  await expect(page.getByRole("radio", { name: "Docs" })).toBeChecked();
  await toTree(page);
  for (const name of ["README", "notes"])
    await expect(tree(page).getByRole("button", { name, exact: true })).toBeVisible();
  await expect(tree(page).getByRole("button", { name: "src", exact: true })).toHaveCount(0);
  await tree(page).getByRole("button", { name: "Expand notes" }).click();
  await tree(page).getByRole("button", { name: "Expand deep" }).click();
  await tree(page).getByRole("button", { name: "Plan", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/notes/deep/Plan$`));
  await expect(editor(page)).toContainText("The plan.");
  if (await back(page).isVisible()) {
    await expect(tree(page)).toBeHidden();
    await page.screenshot({ path: info.outputPath("qa-doc-narrow.png") });
    await back(page).click();
    await expect(tree(page)).toBeVisible();
  } else {
    await expect(tree(page)).toBeVisible();
    await expect(treeRow(page, "Plan")).toHaveClass(/selected/);
  }
  // Survives a reload.
  await page.goto(`/s/${id}/files/d/notes/deep/Plan`);
  await expect(editor(page)).toContainText("The plan.");

  await page.getByRole("radiogroup", { name: "Files" }).getByText("All").click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files$`));
  const all = page.getByRole("navigation", { name: "Files" });
  // Everything in the space's folder, as it is on disk.
  for (const name of readdirSync(repo)) await expect(all.getByText(name, { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("qa-all.png") });
});

test("117: an Auto space with no folder shows No docs, and New doc there makes its first doc", async ({ page }) => {
  const { id } = (await (await page.request.post("/api/spaces", { data: { name: unique("QA Fresh") } })).json()) as {
    id: string;
  };
  await page.goto(`/s/${id}/files/docs`);
  await expect(page.getByText("No docs")).toBeVisible();
  await page.getByRole("button", { name: "New doc" }).click();
  await expect(title(page)).toBeFocused();
  await page.keyboard.type("First");
  await page.keyboard.press("Enter");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("Hello");
  await expect
    .poll(async () => (await (await page.request.get(`/api/spaces/${id}/docs/First`)).json()) as { text?: string })
    .toMatchObject({ text: "Hello\n" });
});

test("118: an edit is on disk after leaving, shows after a reload, and a change on disk shows on focus", async ({
  page,
}) => {
  const { id, repo } = await repoSpace(page, REPO);
  const file = join(repo, "notes/Ideas.md");
  await page.goto(`/s/${id}/files/d/notes/Ideas`);
  await editor(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" More.");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect.poll(() => readFileSync(file, "utf8")).toBe("Ideas here. More.\n");

  await page.goto(`/s/${id}/files/d/notes/Ideas`);
  await expect(editor(page)).toContainText("Ideas here. More.");
  writeFileSync(file, "Changed on disk.\n");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(editor(page)).toContainText("Changed on disk.");
  await expect(editor(page)).not.toContainText("More.");
});

test("118: an edit made just before the page is reloaded is saved", async ({ page }) => {
  const { id, repo } = await repoSpace(page, REPO);
  await page.goto(`/s/${id}/files/d/notes/Ideas`);
  await editor(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Typed.");
  await page.waitForTimeout(300);
  await page.reload();
  await expect.poll(() => readFileSync(join(repo, "notes/Ideas.md"), "utf8")).toBe("Ideas here. Typed.\n");
});

test("119: make a folder and a doc in it, rename it from its title, move it, then delete the folder", async ({
  page,
}) => {
  const { id, repo } = await repoSpace(page, REPO);
  await page.goto(`/s/${id}/files/docs`);
  await toTree(page);
  await tree(page).getByRole("button", { name: "New folder" }).click();
  const folderName = tree(page).getByRole("textbox", { name: "Rename New folder" });
  await expect(folderName).toBeFocused();
  await folderName.fill("drafts");
  await folderName.press("Enter");
  await expect(tree(page).getByRole("button", { name: "drafts", exact: true })).toBeVisible();
  expect(existsSync(join(repo, "drafts"))).toBe(true);

  await tree(page).getByRole("button", { name: "drafts", exact: true }).click();
  await page.locator(".ms-docs-page").getByRole("button", { name: "New doc in drafts" }).click();
  await expect(title(page)).toBeFocused();
  await expect(title(page)).toHaveValue("Untitled");
  await page.keyboard.type("Letter");
  await page.keyboard.press("Enter");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("Dear all");
  await expect
    .poll(() => existsSync(join(repo, "drafts/Letter.md")) && readFileSync(join(repo, "drafts/Letter.md"), "utf8"))
    .toBe("Dear all\n");
  expect(existsSync(join(repo, "drafts/Untitled.md"))).toBe(false);

  await title(page).fill("Letter v2");
  await title(page).press("Enter");
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/drafts/Letter%20v2$`));
  expect(readFileSync(join(repo, "drafts/Letter v2.md"), "utf8")).toBe("Dear all\n");
  expect(existsSync(join(repo, "drafts/Letter.md"))).toBe(false);

  await page.locator(".ms-doc-titlebar").getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  const move = page.getByRole("dialog", { name: "Move Letter v2" });
  await move.getByRole("button", { name: "notes", exact: true }).click();
  await move.getByRole("button", { name: "Move here" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/notes/Letter%20v2$`));
  expect(existsSync(join(repo, "notes/Letter v2.md"))).toBe(true);
  expect(existsSync(join(repo, "drafts/Letter v2.md"))).toBe(false);

  // A folder can't be moved into itself.
  await toTree(page);
  const notes = treeRow(page, "notes");
  await notes.hover();
  await notes.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  const moveFolder = page.getByRole("dialog", { name: "Move notes" });
  await moveFolder.getByRole("button", { name: "Expand notes" }).click();
  await expect(moveFolder.getByRole("button", { name: "deep", exact: true })).toBeDisabled();
  await moveFolder.getByRole("button", { name: "Cancel" }).click();

  await notes.hover();
  await notes.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete notes?" });
  await confirm.getByRole("button", { name: "Delete 3 docs" }).click();
  await expect(confirm).toBeHidden();
  await expect(tree(page).getByRole("button", { name: "notes", exact: true })).toHaveCount(0);
  expect(existsSync(join(repo, "notes"))).toBe(false);
  expect(existsSync(join(repo, "README.md"))).toBe(true);

  await page.reload();
  await toTree(page);
  await expect(tree(page).getByRole("button", { name: "notes", exact: true })).toHaveCount(0);
  await expect(tree(page).getByRole("button", { name: "drafts", exact: true })).toBeVisible();
});
