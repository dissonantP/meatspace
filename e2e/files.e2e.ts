import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** Whether the tree and the open page take turns (a phone, or a tablet beside the navigator): the way back shows. */
/** Whether the docs tree is behind the "All docs" button, once the page shows one or the other. */
const narrow = async (page: Page) => {
  const allDocs = page.getByRole("button", { name: "All docs" });
  await allDocs
    .or(page.getByRole("navigation", { name: "Docs" }))
    .first()
    .waitFor();
  return allDocs.isVisible();
};

/** A repo-like folder with markdown in folders and other files, as an Existing folder space. */
async function repoSpace(page: Page) {
  const repo = join(projectsFixture, unique("repo"));
  for (const [path, text] of Object.entries({
    "README.md": "# Readme\n\nStart with the [[SPEC]].\n",
    "docs/SPEC.md": "# Spec\n\nThe dock is a bar.\n",
    "docs/decisions/Canvas.md": "---\ntitle: Canvas\n---\nOne level at a time.\n",
    "src/App.tsx": "export {}\n",
    "package.json": "{}\n",
  })) {
    mkdirSync(join(repo, path, ".."), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
  const res = await page.request.post("/api/spaces", {
    data: { name: unique("Repo"), settings: { folder: { kind: "existing", path: repo } } },
  });
  expect(res.ok()).toBe(true);
  return { id: ((await res.json()) as { id: string }).id, repo };
}

const tree = (page: Page) => page.getByRole("navigation", { name: "Docs" });
const treeRow = (page: Page, name: string) =>
  tree(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
const title = (page: Page) => page.getByRole("textbox", { name: /^(Doc|Folder) name$/ });
const editor = (page: Page) => page.locator(".ms-doc .ProseMirror");

test("Files shows a repo's docs in folders, opens one beside the tree, and All lists every file", async ({
  page,
}, info) => {
  const { id } = await repoSpace(page);
  await page.goto(`/s/${id}/files/docs`);
  await expect(page.getByRole("radio", { name: "Docs" })).toBeChecked();
  // With room for the tree and a page side by side, the page shows the README rather than the tree again.
  if (["laptop", "wide"].includes(info.project.name)) {
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/README$`));
    await expect(editor(page)).toContainText("Start with the");
  }
  await expect(tree(page).getByRole("button", { name: "README", exact: true })).toBeVisible();
  await expect(tree(page).getByRole("button", { name: "docs", exact: true })).toBeVisible();
  // Folders without markdown in them, like src, aren't docs folders.
  await expect(tree(page).getByRole("button", { name: "src", exact: true })).toHaveCount(0);

  await tree(page).getByRole("button", { name: "Expand docs" }).click();
  await tree(page).getByRole("button", { name: "SPEC", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/docs/SPEC$`));
  await expect(title(page)).toHaveValue("SPEC");
  await expect(editor(page)).toContainText("The dock is a bar.");
  if (await narrow(page)) {
    // One pane at a time, with the way back to the list.
    await expect(tree(page)).toBeHidden();
    await page.screenshot({ path: info.outputPath("doc-phone.png") });
    await page.getByRole("button", { name: "All docs" }).click();
    await expect(tree(page)).toBeVisible();
  } else {
    await expect(tree(page)).toBeVisible();
    await expect(treeRow(page, "SPEC")).toHaveClass(/selected/);
    await page.screenshot({ path: info.outputPath("doc.png") });
  }

  // Back on the tab, it opens where it was left; All is picked there.
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Files" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/(docs|d/docs/SPEC)$`));
  await page.getByRole("radiogroup", { name: "Files" }).getByText("All", { exact: true }).click();
  const all = page.getByRole("navigation", { name: "Files" });
  for (const name of ["docs", "src", "package.json", "README.md"])
    await expect(all.getByText(name, { exact: true })).toBeVisible();
  await all.getByRole("button", { name: "src", exact: true }).click();
  await expect(all.getByText("App.tsx", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("all.png") });
  // Any other file opens in the plain viewer, as monospace text.
  await all.getByRole("button", { name: "App.tsx", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/all/src/App.tsx$`));
  await expect(page.locator(".ms-code .ProseMirror")).toHaveText("export {}\n");
  await expect(page.locator(".ms-code .ProseMirror")).toHaveCSS("font-family", /monospace/);
  await expect(page.getByRole("heading", { name: "App.tsx" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("file.png") });
  if (await all.isHidden()) await page.getByRole("button", { name: "All files" }).click();
  // A markdown file opens as its doc.
  await all.getByRole("button", { name: "README.md", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/README$`));
  await expect(editor(page)).toContainText("Start with the [[SPEC]].");
});

test("All previews an image with its size, and a binary file or a markdown file that isn't a doc plainly", async ({
  page,
}, info) => {
  const { id, repo } = await repoSpace(page);
  // A 2×1 PNG.
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DAwMDAwAAAAP//AwBSxwP9AAAAAElFTkSuQmCC",
    "base64",
  );
  mkdirSync(join(repo, "assets"));
  writeFileSync(join(repo, "assets/logo.png"), png);
  writeFileSync(join(repo, "assets/data.bin"), Buffer.from([0, 1, 2, 0]));
  writeFileSync(join(repo, "assets/Odd #1.md"), "# not a doc");
  await page.goto(`/s/${id}/files/all/assets/logo.png`);
  // The file's folder is open in the tree, the file marked.
  const all = page.getByRole("navigation", { name: "Files" });
  const preview = page.getByRole("img", { name: "logo.png" });
  await expect(preview).toBeVisible();
  await expect(page.locator(".ms-file-image figcaption")).toHaveText(`2 × 1 · ${png.length} B`);
  await page.screenshot({ path: info.outputPath("image.png") });
  if (await all.isHidden()) await page.getByRole("button", { name: "All files" }).click();
  await expect(all.getByRole("button", { name: "Collapse assets" })).toBeVisible();
  await all.getByRole("button", { name: "data.bin", exact: true }).click();
  await expect(page.getByText("Not text or an image · 4 B")).toBeVisible();
  if (await all.isHidden()) await page.getByRole("button", { name: "All files" }).click();
  await all.getByRole("button", { name: "Odd #1.md", exact: true }).click();
  await expect(
    page.getByRole("textbox", { name: "Odd #1.md" }).getByRole("heading", { name: "not a doc" }),
  ).toBeVisible();
  // The crumbs lead back to the top of the folder.
  await page.locator(".ms-doc-crumbs").getByRole("button").first().click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files$`));
});

test("any text file is edited with syntax highlighting, saved as you type, and never over a change made since", async ({
  page,
}, info) => {
  const { id, repo } = await repoSpace(page);
  mkdirSync(join(repo, "site"));
  const html = join(repo, "site/index.html");
  writeFileSync(html, '<!doctype html>\n<h1 class="big">Home</h1>\n');
  await page.goto(`/s/${id}/files/all/site/index.html`);
  const code = page.getByRole("textbox", { name: "index.html" });
  await expect(code).toHaveText(/Home/);
  // HTML is highlighted: its tags, attributes and strings.
  await expect(code.locator(".hljs-name").first()).toHaveText("h1");
  await expect(code.locator(".hljs-attr")).toHaveText("class");
  await expect(code.locator(".hljs-string")).toHaveText('"big"');
  await page.screenshot({ path: info.outputPath("html.png") });
  await code.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("<p>Hi</p>");
  await page.keyboard.press("Enter");
  await expect.poll(() => readFileSync(html, "utf8")).toBe('<!doctype html>\n<h1 class="big">Home</h1>\n<p>Hi</p>\n');
  await expect(page.getByText("Saved")).toBeVisible();
  // Changed on disk meanwhile: the next save is refused, and Reload shows the file as it is now.
  writeFileSync(html, "<h1>Theirs</h1>\n");
  await page.keyboard.type("x");
  await expect(page.getByText(/has changed since it was loaded/)).toBeVisible();
  expect(readFileSync(html, "utf8")).toBe("<h1>Theirs</h1>\n");
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(code).toHaveText("<h1>Theirs</h1>");
  // A file in no known language is plain text, still editable.
  writeFileSync(join(repo, "notes.txt"), "if (x) return 1;\n");
  await page.goto(`/s/${id}/files/all/notes.txt`);
  const plain = page.getByRole("textbox", { name: "notes.txt" });
  await expect(plain).toHaveText("if (x) return 1;");
  await expect(plain.locator("[class^=hljs]")).toHaveCount(0);
});

test("typing [[ suggests docs to link to, and a link to a missing doc is dimmed and makes it", async ({
  page,
}, info) => {
  const { id, repo } = await repoSpace(page);
  await page.goto(`/s/${id}/files/d/README`);
  // The README's [[SPEC]] leads to docs/SPEC by its name alone.
  const spec = editor(page).locator(".ms-wiki", { hasText: "SPEC" });
  await expect(spec).not.toHaveClass(/missing/);
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(" See [[can");
  const picker = page.getByRole("listbox", { name: "Docs" });
  // The space's own docs come first, other spaces' after.
  await expect(picker.getByRole("option").first()).toHaveText("Canvasdocs/decisions");
  await page.screenshot({ path: info.outputPath("picker.png") });
  await page.keyboard.press("Enter");
  await expect(picker).toBeHidden();
  await page.keyboard.type(" and [[Later]]");
  const later = editor(page).locator(".ms-wiki.missing", { hasText: "Later" });
  await expect(later).toBeVisible();
  await expect
    .poll(() => readFileSync(join(repo, "README.md"), "utf8"))
    .toContain("See [[docs/decisions/Canvas]] and [[Later]]");
  await later.click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/Later$`));
  await expect(title(page)).toHaveValue("Later");
  expect(existsSync(join(repo, "Later.md"))).toBe(true);
  // Back on the README, the link isn't dimmed now that its doc is there; following it opens it.
  await page.goBack();
  await expect(editor(page).locator(".ms-wiki", { hasText: "Later" })).not.toHaveClass(/missing/);
  await spec.click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/docs/SPEC$`));
});

test("a link leads to a doc in another space, which lists what links to it, and renaming it keeps the link working", async ({
  page,
}, info) => {
  const from = await repoSpace(page);
  const to = await repoSpace(page);
  const nameOf = async (id: string) =>
    ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { name: string }).name;
  const toName = await nameOf(to.id);
  const fromName = await nameOf(from.id);
  await page.goto(`/s/${from.id}/files/d/README`);
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(` [[${toName}:SP`);
  const picker = page.getByRole("listbox", { name: "Docs" });
  await picker.getByRole("option", { name: new RegExp(`SPEC.*${toName}`) }).click();
  await expect.poll(() => readFileSync(join(from.repo, "README.md"), "utf8")).toContain(`[[${toName}:docs/SPEC]]`);
  // Dimmed until the docs are loaded again, and a click then doesn't follow it.
  const link = editor(page).locator(".ms-wiki", { hasText: `${toName}:docs/SPEC` });
  await expect(link).not.toHaveClass(/missing/);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/s/${to.id}/files/d/docs/SPEC(\\?|$)`));
  const linkedFrom = page.getByRole("region", { name: "Linked from" });
  // Its own README links to it too; the other space's says where it is.
  const fromReadme = linkedFrom.getByRole("button", { name: new RegExp(`README.*${fromName}`) });
  await expect(fromReadme).toBeVisible();
  await page.screenshot({ path: info.outputPath("linked-from.png") });
  // Renaming the target rewrites the link to it.
  await title(page).fill("Spec renamed");
  await title(page).press("Enter");
  await expect(page).toHaveURL(new RegExp(`/s/${to.id}/files/d/docs/Spec%20renamed(\\?|$)`));
  await expect
    .poll(() => readFileSync(join(from.repo, "README.md"), "utf8"))
    .toContain(`[[${toName}:docs/Spec renamed]]`);
  // Back in the source, following it opens the renamed doc.
  await fromReadme.click();
  await expect(page).toHaveURL(new RegExp(`/s/${from.id}/files/d/README(\\?|$)`));
  // Once the docs are loaded again, the link isn't dimmed: only then is a click a follow.
  const renamedLink = editor(page).locator(".ms-wiki", { hasText: "Spec renamed" });
  await expect(renamedLink).not.toHaveClass(/missing/);
  await renamedLink.click();
  await expect(title(page)).toHaveValue("Spec renamed");
});

test("on a touch screen a tap follows a wiki link, and a tap beside it lets its text be edited", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "phone", "needs touch");
  const { id, repo } = await repoSpace(page);
  await page.goto(`/s/${id}/files/d/README`);
  const link = editor(page).locator(".ms-wiki", { hasText: "SPEC" });
  await expect(link).not.toHaveClass(/missing/);
  await link.tap();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/docs/SPEC(\\?|$)`));

  await page.goto(`/s/${id}/files/d/README`);
  await expect(link).not.toHaveClass(/missing/);
  // Just past the link: the caret is at its end, so its brackets show, and a tap in it now moves the caret.
  const box = (await link.boundingBox()) as { x: number; y: number; width: number; height: number };
  await page.touchscreen.tap(box.x + box.width + 1, box.y + box.height / 2);
  await expect(editor(page)).toBeFocused();
  await link.getByText("SPEC").tap();
  await page.keyboard.type("x");
  await expect.poll(() => readFileSync(join(repo, "README.md"), "utf8")).toMatch(/\[\[[SPEC]*x[SPEC]*\]\]/);
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/README(\\?|$)`));
});

test("an Auto space with no folder yet shows No docs with New doc", async ({ page }) => {
  const res = await page.request.post("/api/spaces", { data: { name: unique("Fresh") } });
  const { id } = (await res.json()) as { id: string };
  await page.goto(`/s/${id}/files/docs`);
  await expect(page.getByText("No docs")).toBeVisible();
  await page.getByRole("button", { name: "New doc" }).click();
  await expect(title(page)).toBeFocused();
  await expect(title(page)).toHaveValue("Untitled");
});

test("a doc saves as you type, keeps its frontmatter and links, and shows a change made on disk when you come back", async ({
  page,
}) => {
  const { id, repo } = await repoSpace(page);
  await page.goto(`/s/${id}/files/d/docs/decisions/Canvas`);
  await expect(editor(page)).toContainText("One level at a time.");
  await editor(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Then the next.");
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  const file = join(repo, "docs/decisions/Canvas.md");
  await expect
    .poll(() => readFileSync(file, "utf8"))
    .toBe("---\ntitle: Canvas\n---\nOne level at a time. Then the next.\n");

  await page.goto(`/s/${id}/files/d/README`);
  await editor(page).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Go.");
  await expect.poll(() => readFileSync(join(repo, "README.md"), "utf8")).toContain("Start with the [[SPEC]]. Go.");

  // Another tab's (or an agent's) edit shows once this one has focus again.
  writeFileSync(join(repo, "README.md"), "# Readme\n\nChanged elsewhere.\n");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(editor(page)).toContainText("Changed elsewhere.");
});

test("make a folder and a doc in it, rename the doc from its title, move it, then delete the folder", async ({
  page,
}) => {
  const { id, repo } = await repoSpace(page);
  await page.goto(`/s/${id}/files/docs`);
  const docsTree = tree(page);

  // A new folder at the top, named in its row.
  await docsTree.getByRole("button", { name: "New folder" }).click();
  const name = docsTree.getByRole("textbox", { name: "Rename New folder" });
  await expect(name).toBeFocused();
  await name.fill("plans");
  await name.press("Enter");
  await expect(docsTree.getByRole("button", { name: "plans", exact: true })).toBeVisible();
  expect(existsSync(join(repo, "plans"))).toBe(true);

  // A doc in it: its title is ready to type over, and Enter goes on to the body.
  await docsTree.getByRole("button", { name: "plans", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/f/plans$`));
  // The open folder's page has the New buttons (the tree's are left out, so there's one set).
  await page.locator(".ms-docs-page").getByRole("button", { name: "New doc in plans" }).click();
  await expect(title(page)).toBeFocused();
  await page.keyboard.type("Roadmap");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/plans/Roadmap$`));
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("Ship it");
  await expect
    .poll(() => existsSync(join(repo, "plans/Roadmap.md")) && readFileSync(join(repo, "plans/Roadmap.md"), "utf8"))
    .toBe("Ship it\n");
  expect(existsSync(join(repo, "plans/Untitled.md"))).toBe(false);

  // Renamed from its title.
  await title(page).fill("Roadmap 2027");
  await title(page).press("Enter");
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/plans/Roadmap%202027$`));
  expect(readFileSync(join(repo, "plans/Roadmap 2027.md"), "utf8")).toBe("Ship it\n");

  // Moved into docs with the ⋯ menu.
  await page.locator(".ms-doc-titlebar").getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  const dialog = page.getByRole("dialog", { name: "Move Roadmap 2027" });
  await dialog.getByRole("button", { name: "docs", exact: true }).click();
  await dialog.getByRole("button", { name: "Move here" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/docs/Roadmap%202027$`));
  expect(existsSync(join(repo, "docs/Roadmap 2027.md"))).toBe(true);
  await expect(editor(page)).toContainText("Ship it");

  // The docs folder deleted, everything in it with it.
  if (await narrow(page)) await page.getByRole("button", { name: "All docs" }).click();
  const row = treeRow(page, "docs");
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const confirm = page.getByRole("dialog", { name: "Delete docs?" });
  await confirm.getByRole("button", { name: "Delete 3 docs" }).click();
  await expect(confirm).toBeHidden();
  await expect(docsTree.getByRole("button", { name: "docs", exact: true })).toHaveCount(0);
  expect(existsSync(join(repo, "docs"))).toBe(false);
  expect(existsSync(join(repo, "plans"))).toBe(true);
});

test("a doc made after renaming the last new one starts empty, and a rename onto a taken name is put back", async ({
  page,
}) => {
  const { id, repo } = await repoSpace(page);
  await page.goto(`/s/${id}/files/d/README`);
  const newDoc = async () => {
    await expect(title(page)).toBeVisible();
    if (await narrow(page)) await page.getByRole("button", { name: "All docs" }).click();
    await tree(page).getByRole("button", { name: "New doc" }).click();
  };

  await newDoc();
  await expect(title(page)).toBeFocused();
  await page.keyboard.type("Plan");
  await page.keyboard.press("Enter");
  await expect(editor(page)).toBeFocused();
  await page.keyboard.type("The plan");
  await expect
    .poll(() => existsSync(join(repo, "Plan.md")) && readFileSync(join(repo, "Plan.md"), "utf8"))
    .toBe("The plan\n");

  await newDoc();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/Untitled$`));
  await expect(title(page)).toHaveValue("Untitled");
  await expect(editor(page)).not.toContainText("The plan");
  await editor(page).click();
  await page.keyboard.type("Other");
  await expect.poll(() => readFileSync(join(repo, "Untitled.md"), "utf8")).toBe("Other\n");
  expect(readFileSync(join(repo, "Plan.md"), "utf8")).toBe("The plan\n");

  // README is taken: the title is marked, keeping what was typed so it can be fixed.
  await title(page).fill("README");
  await title(page).press("Enter");
  await expect(title(page)).toHaveAttribute("aria-invalid", "true");
  await expect(title(page)).toHaveAttribute("title", "README is already there");
  await expect(title(page)).toHaveValue("README");
  await expect(title(page)).toBeFocused();
  // Esc puts the name back.
  await title(page).press("Escape");
  await expect(title(page)).toHaveValue("Untitled");
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/Untitled$`));
});

test("a link clicked before the docs index is in is followed once it is", async ({ page }) => {
  const { id } = await repoSpace(page);
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/spaces/doc-index", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/s/${id}/files/d/README`);
  await editor(page).locator(".ms-wiki", { hasText: "SPEC" }).click();
  release();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/docs/SPEC(\\?|$)`));
  await expect(title(page)).toHaveValue("SPEC");
});

test("clicked twice before the docs index is in, a link to a missing doc makes it once and opens it", async ({
  page,
}) => {
  const { id, repo } = await repoSpace(page);
  writeFileSync(join(repo, "Notes.md"), "See [[Nowhere]].\n");
  let release = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/spaces/doc-index", async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`/s/${id}/files/d/Notes`);
  const link = editor(page).locator(".ms-wiki", { hasText: "Nowhere" });
  await link.click();
  await link.click();
  release();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/Nowhere(\\?|$)`));
  await expect(title(page)).toHaveValue("Nowhere");
  expect(existsSync(join(repo, "Nowhere.md"))).toBe(true);
  await expect(page.locator(".ms-files").getByRole("alert")).toHaveCount(0);
  // One step back is the doc it was followed from.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/Notes(\\?|$)`));
});
