import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

// QA flows for tasks 120 (wiki links), 121 (Linked from, links to other spaces) and 122 (All and the
// plain file viewer), checked against the files on disk.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const filesTree = (page: Page) => page.getByRole("navigation", { name: "Files" });
const title = (page: Page) => page.getByRole("textbox", { name: "Doc name" });
const editor = (page: Page) => page.locator(".ms-doc .ProseMirror");
const picker = (page: Page) => page.getByRole("listbox", { name: "Docs" });
const linkedFrom = (page: Page) => page.getByRole("region", { name: "Linked from" });
/** On a phone (or a tablet beside the navigator) the tree and the open file take turns. */
const toFiles = async (page: Page) => {
  const back = page.getByRole("button", { name: "All files" });
  if (await back.isVisible()) await back.click();
  await expect(filesTree(page)).toBeVisible();
};
const read = (path: string) => readFileSync(path, "utf8");
// A 2×1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DAwMDAwAAAAP//AwBSxwP9AAAAAElFTkSuQmCC",
  "base64",
);

function folder(files: Record<string, string | Buffer>) {
  const path = join(projectsFixture, unique("qa2"));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(path, file, ".."), { recursive: true });
    writeFileSync(join(path, file), body);
  }
  return path;
}

async function space(page: Page, name: string, path?: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name,
      ...(parentId && { parentId }),
      ...(path && { settings: { folder: { kind: "existing", path } } }),
    },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

/** Puts the caret at the end of the open doc. */
async function typeAtEnd(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}

test.describe("122 All and the plain file viewer", () => {
  test("folders expand in place; a .ts file opens as monospace text, an image with its size, a .md doc in the editor", async ({
    page,
  }, info) => {
    const outside = folder({ "secret.txt": "top secret\n" });
    const repo = folder({
      "README.md": "# Readme\n\nThe readme.\n",
      "src/main.ts": "const x: number = 1;\n",
      "src/deep/er/inner.ts": "export const inner = 2;\n",
      "assets/logo.png": PNG,
      "assets/data.bin": Buffer.from([0, 1, 2, 0]),
      "empty.txt": "",
    });
    symlinkSync(join(outside, "secret.txt"), join(repo, "link.txt"));
    const id = await space(page, unique("Files"), repo);
    await page.goto(`/s/${id}/files/docs`);
    await page.getByRole("radiogroup", { name: "Files" }).getByText("All").click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files$`));
    const all = filesTree(page);

    // Folders expand in place, one level at a time.
    await expect(all.getByText("main.ts", { exact: true })).toHaveCount(0);
    await all.getByRole("button", { name: "src", exact: true }).click();
    await expect(all.getByText("main.ts", { exact: true })).toBeVisible();
    await expect(all.getByText("er", { exact: true })).toHaveCount(0);
    await all.getByRole("button", { name: "deep", exact: true }).click();
    await all.getByRole("button", { name: "er", exact: true }).click();
    await expect(all.getByText("inner.ts", { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("all-expanded.png") });

    // A .ts file: monospace text, its path in the URL; it's still there after a reload.
    await all.getByRole("button", { name: "main.ts", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/all/src/main.ts$`));
    const text = page.locator(".ms-code .ProseMirror");
    await expect(text).toHaveText("const x: number = 1;\n");
    await expect(text).toHaveCSS("font-family", /mono/i);
    await page.screenshot({ path: info.outputPath("ts.png") });
    await page.reload();
    await expect(text).toHaveText("const x: number = 1;\n");
    await toFiles(page);
    await expect(all.getByRole("button", { name: "Collapse src" })).toBeVisible();

    // An image: a preview with its pixel and file size.
    await all.getByRole("button", { name: "assets", exact: true }).click();
    await all.getByRole("button", { name: "logo.png", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/all/assets/logo.png$`));
    const img = page.getByRole("img", { name: "logo.png" });
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(2);
    await expect(page.locator(".ms-file-image figcaption")).toHaveText(`2 × 1 · ${PNG.length} B`);
    await page.screenshot({ path: info.outputPath("image.png") });

    // A binary file says so; an empty one opens empty, to be written.
    await toFiles(page);
    await all.getByRole("button", { name: "data.bin", exact: true }).click();
    await expect(page.getByText("Not text or an image · 4 B")).toBeVisible();
    await toFiles(page);
    await all.getByRole("button", { name: "empty.txt", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "empty.txt" })).toHaveText("");

    // A symlink that is the file itself is followed, wherever it leads (docs/SECURITY.md); a path out of the folder isn't.
    await toFiles(page);
    await all.getByRole("button", { name: "link.txt", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/all/link.txt$`));
    await expect(page.getByRole("textbox", { name: "link.txt" })).toContainText("top secret");
    const climb = `src/..%2f..%2f${outside.split("/").pop()}%2fsecret.txt`;
    expect((await page.request.get(`/api/spaces/${id}/file/${climb}`)).ok()).toBe(false);

    // A markdown doc opens in Docs, in the editor.
    await toFiles(page);
    await all.getByRole("button", { name: "README.md", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/README$`));
    await expect(editor(page)).toContainText("The readme.");
    await expect(page.getByRole("radiogroup", { name: "Files" }).getByRole("radio", { name: "Docs" })).toBeChecked();
  });

  test("a long file reads down the page rather than in a short box", async ({ page }, info) => {
    const lines = Array.from({ length: 300 }, (_, i) => `export const v${i} = ${i};`).join("\n");
    const repo = folder({ "long.ts": `${lines}\n` });
    const id = await space(page, unique("Long"), repo);
    await page.goto(`/s/${id}/files/all/long.ts`);
    const text = page.locator(".ms-code .ProseMirror");
    await expect(text).toContainText("export const v299 = 299;");
    await page.screenshot({ path: info.outputPath("long.png") });
    // The box isn't cut short with the page empty under it: it isn't a scroller of its own.
    const box = await text.evaluate((el) => ({ client: el.clientHeight, scroll: el.scrollHeight }));
    expect(box.scroll).toBeLessThanOrEqual(box.client + 1);
  });
});

test.describe("120 wiki links", () => {
  test("typing [[ suggests docs, Enter inserts one, and a link to a missing doc is dimmed and made on click", async ({
    page,
  }, info) => {
    const repo = folder({ "README.md": "# Readme\n\nStart.\n", "docs/Plan.md": "The plan.\n" });
    const other = folder({ "plan.md": "Someone else's plan.\n" });
    const id = await space(page, unique("Links"), repo);
    const otherName = unique("Elsewhere");
    await space(page, otherName, other);
    await page.goto(`/s/${id}/files/d/README`);
    await expect(editor(page)).toContainText("Start.");

    // Own space's docs first, then other spaces'.
    await typeAtEnd(page, " See [[pla");
    await expect(picker(page)).toBeVisible();
    const options = picker(page).getByRole("option");
    await expect(options.first()).toHaveText("Plandocs");
    await expect(picker(page).getByRole("option", { name: new RegExp(`plan.*${otherName}`) })).toBeVisible();
    await page.screenshot({ path: info.outputPath("picker.png") });
    await page.keyboard.press("Enter");
    await expect(picker(page)).toBeHidden();
    await expect.poll(() => read(join(repo, "README.md"))).toContain("See [[docs/Plan]]");

    // Esc closes the picker and leaves what was typed.
    await page.keyboard.type(" and [[Pl");
    await expect(picker(page)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker(page)).toBeHidden();
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");

    // A typed link to a doc that isn't there is dimmed, also after a reload.
    await page.keyboard.type("[[Missing doc]]");
    await expect.poll(() => read(join(repo, "README.md"))).toContain("[[Missing doc]]");
    await page.reload();
    const missing = editor(page).locator(".ms-wiki.missing", { hasText: "Missing doc" });
    await expect(missing).toBeVisible();
    await expect(editor(page).locator(".ms-wiki", { hasText: "docs/Plan" }).first()).not.toHaveClass(/missing/);
    await page.screenshot({ path: info.outputPath("missing.png") });

    // Clicking it makes the doc and opens it.
    await missing.click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/Missing%20doc$`));
    await expect(title(page)).toHaveValue("Missing doc");
    expect(existsSync(join(repo, "Missing doc.md"))).toBe(true);
    await page.goBack();
    await expect(editor(page).locator(".ms-wiki", { hasText: "Missing doc" }).first()).not.toHaveClass(/missing/);

    // The inserted link leads to its doc.
    await editor(page).locator(".ms-wiki", { hasText: "docs/Plan" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/docs/Plan$`));
    await expect(editor(page)).toContainText("The plan.");
  });
});

test.describe("121 Linked from and links to other spaces", () => {
  test("a link to a doc in a nested space names it by its path, is followed, shows in Linked from, and survives a rename", async ({
    page,
  }, info) => {
    const parent = unique("Repos");
    const child = unique("Stick");
    const parentId = await space(page, parent);
    const target = folder({ "notes/plan.md": "The plan.\n" });
    const childId = await space(page, child, target, parentId);
    const source = folder({ "README.md": "# Readme\n\nStart.\n" });
    const sourceName = unique("Source");
    const sourceId = await space(page, sourceName, source);

    await page.goto(`/s/${sourceId}/files/d/README`);
    await expect(editor(page)).toContainText("Start.");
    await typeAtEnd(page, " [[pla");
    await picker(page)
      .getByRole("option", { name: new RegExp(`plan.*${parent}/${child}`) })
      .click();
    const link = `[[${parent}/${child}:notes/plan]]`;
    await expect.poll(() => read(join(source, "README.md"))).toContain(link);
    await page.keyboard.type(" end");

    // Followed, into the other space.
    await editor(page).locator(".ms-wiki", { hasText: "notes/plan" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/s/${childId}/files/d/notes/plan(\\?|$)`));
    await expect(editor(page)).toContainText("The plan.");
    const from = linkedFrom(page).getByRole("button", { name: new RegExp(`README.*${sourceName}`) });
    await expect(from).toBeVisible();
    await page.screenshot({ path: info.outputPath("linked-from.png") });
    await page.reload();
    await expect(from).toBeVisible();

    // Renamed from its title: the link follows.
    await title(page).fill("plan v2");
    await title(page).press("Enter");
    await expect(page).toHaveURL(new RegExp(`/s/${childId}/files/d/notes/plan%20v2(\\?|$)`));
    await expect.poll(() => read(join(source, "README.md"))).toContain(`[[${parent}/${child}:notes/plan v2]]`);
    await expect(from).toBeVisible();
    await from.click();
    await expect(page).toHaveURL(new RegExp(`/s/${sourceId}/files/d/README(\\?|$)`));
    await editor(page).locator(".ms-wiki", { hasText: "plan v2" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/s/${childId}/files/d/notes/plan%20v2(\\?|$)`));
    await expect(title(page)).toHaveValue("plan v2");
  });

  test("renaming or moving a space, or moving a folder, rewrites links to it in every space, keeping labels and headers", async ({
    page,
  }) => {
    const a = unique("A");
    const b = unique("B");
    const aId = await space(page, a);
    const bId = await space(page, b);
    const target = folder({ "notes/plan.md": "The plan.\n" });
    const child = unique("Kid");
    const childId = await space(page, child, target, aId);
    const source = folder({
      "README.md": `Go [[${a}/${child}:notes/plan#Top|the plan]] or [[${a}/${child}:notes/plan]].\n`,
    });
    const sourceId = await space(page, unique("Src"), source);
    // The target space's own local link.
    writeFileSync(join(target, "Index.md"), "See [[notes/plan]].\n");

    // A space's rename or move rewrites links after it has answered.
    const renamed = unique("A2");
    expect((await page.request.patch(`/api/spaces/${aId}`, { data: { name: renamed } })).ok()).toBe(true);
    await expect
      .poll(() => read(join(source, "README.md")))
      .toBe(`Go [[${renamed}/${child}:notes/plan#Top|the plan]] or [[${renamed}/${child}:notes/plan]].\n`);
    expect((await page.request.post(`/api/spaces/${childId}/move`, { data: { parentId: bId } })).ok()).toBe(true);
    await expect
      .poll(() => read(join(source, "README.md")))
      .toBe(`Go [[${b}/${child}:notes/plan#Top|the plan]] or [[${b}/${child}:notes/plan]].\n`);
    const moved = await page.request.post(`/api/spaces/${childId}/move-doc-folder`, {
      data: { from: "notes", to: "plans" },
    });
    expect(moved.ok()).toBe(true);
    await expect
      .poll(() => read(join(source, "README.md")))
      .toBe(`Go [[${b}/${child}:plans/plan#Top|the plan]] or [[${b}/${child}:plans/plan]].\n`);
    expect(read(join(target, "Index.md"))).toBe("See [[plans/plan]].\n");

    // Still followed in the app.
    await page.goto(`/s/${sourceId}/files/d/README`);
    await editor(page).locator(".ms-wiki", { hasText: "the plan" }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${childId}/files/d/plans/plan(\\?|$)`));
    await expect(editor(page)).toContainText("The plan.");
  });

  test("a sibling's name is refused when making or moving a space, and the form and Move dialog say so", async ({
    page,
  }) => {
    const top = unique("Top");
    const topId = await space(page, top);
    const taken = unique("Taken");
    await space(page, taken, undefined, topId);
    const mover = unique("Mover");
    // A space of the same name elsewhere is fine; moving it next to its namesake isn't.
    const otherTop = await space(page, unique("Other"));
    const twinId = await space(page, taken, undefined, otherTop);
    await space(page, mover);

    // New space under Top with the taken name.
    await page.goto(`/s/${topId}`);
    await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
    const form = page.getByRole("dialog", { name: "New space" });
    await form.getByRole("combobox", { name: "Parent" }).click();
    await page.getByRole("treeitem", { name: top }).click();
    await form.getByRole("textbox", { name: "Name" }).fill(taken);
    await form.getByRole("button", { name: "Create" }).click();
    await expect(form.getByText(`${top} already has a space named ${taken}`)).toBeVisible();
    await expect(form).toBeVisible();
    await form.getByRole("button", { name: "Cancel" }).click();

    // Move its twin under Top.
    await page.goto(`/s/${twinId}`);
    const view = page.getByRole("region", { name: taken, exact: true });
    await view.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    const dialog = page.getByRole("dialog", { name: `Move ${taken}` });
    await dialog.getByRole("button", { name: top, exact: true }).click();
    await dialog.getByRole("button", { name: `Move into ${top}` }).click();
    await expect(dialog.getByText(`${top} already has a space named ${taken}`)).toBeVisible();
    const tree = (await (await page.request.get("/api/spaces")).json()) as {
      children: { id: string; children: { id: string }[] }[];
    };
    expect(tree.children.find((c) => c.id === otherTop)?.children.map((c) => c.id)).toContain(twinId);
  });

  test("a space can't be named with what a link to its docs gives meaning to, such as | or /", async ({ page }) => {
    for (const name of [`${unique("Pi")}|pe`, `${unique("X")}/Y`, `${unique("A")}]]b`]) {
      const res = await page.request.post("/api/spaces", { data: { name } });
      expect(res.status()).toBe(400);
      expect(((await res.json()) as { error: string }).error).toMatch(/space names can't have/);
    }
    // Nor renamed to one, and the New space form says why.
    const id = await space(page, unique("Plain"));
    const rename = await page.request.patch(`/api/spaces/${id}`, { data: { name: "a/b" } });
    expect(rename.status()).toBe(400);
    await page.goto("/");
    await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
    const form = page.getByRole("dialog", { name: "New space" });
    await form.getByRole("textbox", { name: "Name" }).fill(`${unique("Q")}|r`);
    await form.getByRole("button", { name: "Create" }).click();
    await expect(form.getByText(/space names can't have/)).toBeVisible();
    await expect(form).toBeVisible();
  });
});
