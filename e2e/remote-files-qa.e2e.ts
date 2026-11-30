import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

// QA flows for task 170: Files and the Site for a space on another host. The `fake` host's prefix
// (`env`) can't tell a remote call from a local one, so these use a host of their own whose prefix
// runs each command in a bubblewrap sandbox where VIRT shows HIDDEN's contents. On this machine VIRT
// stays empty, so anything read or written here instead of through the prefix fails or shows.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");
const hasBwrap = (() => {
  try {
    execFileSync("bwrap", ["--dev-bind", "/", "/", "true"]);
    return true;
  } catch {
    return false;
  }
})();
test.skip(!hasBwrap, "needs bubblewrap for a host whose files aren't this machine's");

const port = Number(process.env.MEATSPACE_E2E_PORT ?? 8197);
const config = join(tmpdir(), `meatspace-e2e-${port}`);
const base = join(tmpdir(), `meatspace-e2e-qa-remote-${port}`);
const HIDDEN = join(base, "hidden");
const VIRT = join(base, "virt");
const HOST = "qa-sandbox";
const DOWN = "qa-down";
const sandbox = ["bwrap", "--dev-bind", "/", "/", "--bind", HIDDEN, VIRT];
const fakeAgent = `mkdir -p ${config}/fake-agent && exec ${join(import.meta.dirname, "..")}/node_modules/.bin/tsx ${join(import.meta.dirname, "..")}/server/src/agents/testing/fake-agent.ts ${config}/fake-agent`;

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const read = (path: string) => readFileSync(path, "utf8");
const tree = (page: Page) => page.getByRole("navigation", { name: "Docs" });
const filesTree = (page: Page) => page.getByRole("navigation", { name: "Files" });
const treeRow = (page: Page, name: string) =>
  tree(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
const title = (page: Page) => page.getByRole("textbox", { name: "Doc name" });
const editor = (page: Page) => page.locator(".ms-doc .ProseMirror");
const picker = (page: Page) => page.getByRole("listbox", { name: "Docs" });
const linkedFrom = (page: Page) => page.getByRole("region", { name: "Linked from" });
const frame = (page: Page) => page.frameLocator("iframe.ms-site-frame");
const toTree = async (page: Page) => {
  const back = page.getByRole("button", { name: "All docs" });
  if (await back.isVisible()) await back.click();
  await expect(tree(page)).toBeVisible();
};
const toFiles = async (page: Page) => {
  const back = page.getByRole("button", { name: "All files" });
  if (await back.isVisible()) await back.click();
  await expect(filesTree(page)).toBeVisible();
};
async function typeAtEnd(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type(text);
}
// A 2×1 PNG.
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DAwMDAwAAAAP//AwBSxwP9AAAAAElFTkSuQmCC",
  "base64",
);

test.beforeEach(async ({ page }) => {
  mkdirSync(HIDDEN, { recursive: true });
  mkdirSync(VIRT, { recursive: true });
  const put = async (name: string, data: object) => {
    const res = await page.request.put(`/api/hosts/${name}`, { data });
    expect(res.ok(), await res.text()).toBe(true);
  };
  await put(HOST, { command: [...sandbox, "sh", "-c", fakeAgent], prefix: sandbox, roots: [VIRT] });
  await put(DOWN, { command: ["sh", "-c", "exit 255"], prefix: ["/nonexistent/qa-prefix"], roots: [VIRT] });
});

/** A folder on the sandbox host: `real` is where its files are, `path` its path on that host. */
function remoteFolder(files: Record<string, string | Buffer>) {
  const name = unique("r");
  const real = join(HIDDEN, name);
  mkdirSync(real, { recursive: true });
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(real, file, ".."), { recursive: true });
    writeFileSync(join(real, file), body);
  }
  return { real, path: join(VIRT, name) };
}

async function makeSpace(page: Page, name: string, path: string, host?: string) {
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path }, ...(host && { host }) } },
  });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { id: string }).id;
}

async function remoteSpace(page: Page, files: Record<string, string | Buffer>) {
  const { real, path } = remoteFolder(files);
  const name = unique("QA Remote");
  const id = await makeSpace(page, name, path, HOST);
  return { id, real, path, name };
}

function localFolder(files: Record<string, string>) {
  const path = join(projectsFixture, unique("qa-local"));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(path, file, ".."), { recursive: true });
    writeFileSync(join(path, file), body);
  }
  mkdirSync(path, { recursive: true });
  return path;
}

/** Nothing landed on this machine at the remote path. */
const nothingHere = (path: string) => expect(existsSync(path), `${path} on this machine`).toBe(false);

test.describe("170 Files › Docs on another host", () => {
  test("tree, open, edit and save, a change there shows, new folder and doc, rename, move, delete", async ({
    page,
  }, info) => {
    // Every step runs a script on the host: well past the usual timeout when the machine is busy.
    test.slow();
    const { id, real, path } = await remoteSpace(page, {
      "README.md": "# Readme\n\nHello.\n",
      "notes/Ideas.md": "Ideas here.\n",
      "notes/deep/Plan.md": "The plan.\n",
      "src/main.ts": "export {}\n",
    });
    await page.goto(`/s/${id}/files/docs`);
    await toTree(page);
    for (const name of ["README", "notes"])
      await expect(tree(page).getByRole("button", { name, exact: true })).toBeVisible();
    await expect(tree(page).getByRole("button", { name: "src", exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("docs-tree.png") });
    await tree(page).getByRole("button", { name: "Expand notes" }).click();
    await tree(page).getByRole("button", { name: "Expand deep" }).click();
    await tree(page).getByRole("button", { name: "Plan", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/notes/deep/Plan$`));
    await expect(editor(page)).toContainText("The plan.");
    await page.screenshot({ path: info.outputPath("doc.png") });

    // Edit, saved there; after a reload it's still there.
    await editor(page).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" More.");
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await expect.poll(() => read(join(real, "notes/deep/Plan.md"))).toBe("The plan. More.\n");
    await page.reload();
    await expect(editor(page)).toContainText("The plan. More.");
    // A change made there shows on focus.
    writeFileSync(join(real, "notes/deep/Plan.md"), "Changed there.\n");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(editor(page)).toContainText("Changed there.");

    // New folder (at the top, nothing open), a new doc in it, renamed from its title, moved.
    await page.goto(`/s/${id}/files/docs`);
    await toTree(page);
    await tree(page).getByRole("button", { name: "New folder" }).click();
    const folderName = tree(page).getByRole("textbox", { name: "Rename New folder" });
    await folderName.fill("drafts");
    await folderName.press("Enter");
    await expect(tree(page).getByRole("button", { name: "drafts", exact: true })).toBeVisible();
    await expect.poll(() => existsSync(join(real, "drafts"))).toBe(true);
    await tree(page).getByRole("button", { name: "drafts", exact: true }).click();
    await page.locator(".ms-docs-page").getByRole("button", { name: "New doc in drafts" }).click();
    await expect(title(page)).toBeFocused();
    await page.keyboard.type("Letter");
    await page.keyboard.press("Enter");
    await expect(editor(page)).toBeFocused();
    await page.keyboard.type("Dear all");
    await expect
      .poll(() => existsSync(join(real, "drafts/Letter.md")) && read(join(real, "drafts/Letter.md")))
      .toBe("Dear all\n");
    await title(page).fill("Letter v2");
    await title(page).press("Enter");
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/drafts/Letter%20v2$`));
    await expect.poll(() => existsSync(join(real, "drafts/Letter v2.md"))).toBe(true);
    expect(existsSync(join(real, "drafts/Letter.md"))).toBe(false);

    await page.locator(".ms-doc-titlebar").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    const move = page.getByRole("dialog", { name: "Move Letter v2" });
    await move.getByRole("button", { name: "notes", exact: true }).click();
    await move.getByRole("button", { name: "Move here" }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/notes/Letter%20v2$`));
    expect(read(join(real, "notes/Letter v2.md"))).toBe("Dear all\n");
    expect(existsSync(join(real, "drafts/Letter v2.md"))).toBe(false);

    // Move a folder (drafts, now empty, into notes), then rename it there.
    await toTree(page);
    const drafts = treeRow(page, "drafts");
    await drafts.hover();
    await drafts.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Move to…" }).click();
    const moveFolder = page.getByRole("dialog", { name: "Move drafts" });
    await moveFolder.getByRole("button", { name: "notes", exact: true }).click();
    await moveFolder.getByRole("button", { name: "Move here" }).click();
    await expect(moveFolder).toBeHidden();
    await expect.poll(() => existsSync(join(real, "notes/drafts"))).toBe(true);
    expect(existsSync(join(real, "drafts"))).toBe(false);
    const renamed = await page.request.post(`/api/spaces/${id}/move-doc-folder`, {
      data: { from: "notes/deep", to: "plans" },
    });
    expect(renamed.ok(), await renamed.text()).toBe(true);
    expect(read(join(real, "plans/Plan.md"))).toBe("Changed there.\n");

    // Delete a doc, then a folder.
    await page.goto(`/s/${id}/files/d/README`);
    await expect(editor(page)).toContainText("Hello.");
    await page.locator(".ms-doc-titlebar").getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect.poll(() => existsSync(join(real, "README.md"))).toBe(false);
    // The deleted doc closes on its own.
    await expect(page).not.toHaveURL(/\/files\/d\/README$/);
    await toTree(page);
    const notes = treeRow(page, "notes");
    await notes.hover();
    await notes.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const confirm = page.getByRole("dialog", { name: "Delete notes?" });
    await confirm.getByRole("button", { name: "Delete 2 docs" }).click();
    await expect(confirm).toBeHidden();
    expect(existsSync(join(real, "notes"))).toBe(false);
    expect(read(join(real, "src/main.ts"))).toBe("export {}\n");

    await page.reload();
    await toTree(page);
    await expect(tree(page).getByRole("button", { name: "notes", exact: true })).toHaveCount(0);
    await expect(tree(page).getByRole("button", { name: "README", exact: true })).toHaveCount(0);
    await expect(tree(page).getByRole("button", { name: "plans", exact: true })).toBeVisible();
    nothingHere(join(path, "src"));
  });

  test("bad names and paths are refused, nothing outside the folder is reached", async ({ page }) => {
    const outside = remoteFolder({ "secret.md": "top secret\n" });
    const { id, real } = await remoteSpace(page, { "README.md": "# Readme\n" });
    symlinkSync(join(outside.path, "secret.md"), join(real, "link.md"));
    symlinkSync(outside.path, join(real, "out"));
    expect((await page.request.get(`/api/spaces/${id}/docs/nope`)).status()).toBe(404);
    for (const name of ["link", "out/secret", `..%2f${outside.path.split("/").pop()}%2fsecret`]) {
      const res = await page.request.get(`/api/spaces/${id}/docs/${name}`);
      expect(res.ok(), name).toBe(false);
      expect(await res.text(), name).not.toContain("top secret");
    }
    for (const name of ["out/new", "../escaped", "link"]) {
      const res = await page.request.put(`/api/spaces/${id}/docs/${name}`, { data: { text: "x\n" } });
      expect(res.ok(), name).toBe(false);
    }
    expect(read(join(outside.real, "secret.md"))).toBe("top secret\n");
    expect(existsSync(join(outside.real, "new.md"))).toBe(false);
    expect(existsSync(join(HIDDEN, "escaped.md"))).toBe(false);
    for (const p of ["link.md", "out/secret.md", `..%2f${outside.path.split("/").pop()}%2fsecret.md`]) {
      const res = await page.request.get(`/api/spaces/${id}/file/${p}`);
      expect(res.ok(), p).toBe(false);
    }
    // A save over a changed version is refused (412), as here.
    const etag = (await page.request.get(`/api/spaces/${id}/docs/README`)).headers().etag as string;
    expect(etag).toBeTruthy();
    writeFileSync(join(real, "README.md"), "# Changed there\n");
    const stale = await page.request.put(`/api/spaces/${id}/docs/README`, {
      data: { text: "mine\n" },
      headers: { "If-Match": etag },
    });
    expect(stale.status()).toBe(412);
    expect(read(join(real, "README.md"))).toBe("# Changed there\n");
    const local = localFolder({ "README.md": "# Readme\n" });
    const localId = await makeSpace(page, unique("QA Same"), local);
    const localTag = (await page.request.get(`/api/spaces/${localId}/docs/README`)).headers().etag as string;
    writeFileSync(join(local, "README.md"), "# Changed here\n");
    const localStale = await page.request.put(`/api/spaces/${localId}/docs/README`, {
      data: { text: "mine\n" },
      headers: { "If-Match": localTag },
    });
    expect(localStale.status()).toBe(412);
    // Text that isn't plain ASCII survives the trip.
    const odd = "Ünïcødé ✓ — 'quotes' \"dq\" $HOME `x` \\n EOF\nEOF\n";
    expect((await page.request.put(`/api/spaces/${id}/docs/odd name`, { data: { text: odd } })).ok()).toBe(true);
    expect(read(join(real, "odd name.md"))).toBe(odd);
    expect(((await (await page.request.get(`/api/spaces/${id}/docs/odd name`)).json()) as { text: string }).text).toBe(
      odd,
    );
  });

  test("a space whose host can't be reached: Files says so, other spaces' docs and links still work", async ({
    page,
  }) => {
    const { path } = remoteFolder({ "README.md": "# Down\n" });
    const downId = await makeSpace(page, unique("QA Down"), path, DOWN);
    const local = localFolder({ "README.md": "# Here\n" });
    const localName = unique("QA Here");
    await makeSpace(page, localName, local);
    const index = await page.request.get("/api/spaces/doc-index");
    expect(index.ok(), await index.text()).toBe(true);
    expect(JSON.stringify(await index.json())).toContain(localName);
    const docs = await page.request.get(`/api/spaces/${downId}/docs/README`);
    expect(docs.ok()).toBe(false);
    await page.goto(`/s/${downId}/files/docs`);
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  });
});

test.describe("170 links with a space on another host", () => {
  test("a local doc links into the remote space by the picker, is followed, shows in Linked from, follows a rename and a folder move; and back", async ({
    page,
  }, info) => {
    const {
      id: remoteId,
      real,
      name: remoteName,
    } = await remoteSpace(page, {
      "notes/plan.md": "The plan.\n",
      "Index.md": "See [[notes/plan]].\n",
    });
    const local = localFolder({ "README.md": "# Readme\n\nStart.\n" });
    const localName = unique("QA Local");
    const localId = await makeSpace(page, localName, local);

    await page.goto(`/s/${localId}/files/d/README`);
    await expect(editor(page)).toContainText("Start.");
    await typeAtEnd(page, " [[pla");
    await picker(page)
      .getByRole("option", { name: new RegExp(`plan.*${remoteName}`) })
      .click();
    await expect.poll(() => read(join(local, "README.md"))).toContain(`[[${remoteName}:notes/plan]]`);
    await page.keyboard.type(" end");

    await editor(page).locator(".ms-wiki", { hasText: "notes/plan" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/s/${remoteId}/files/d/notes/plan(\\?|$)`));
    await expect(editor(page)).toContainText("The plan.");
    const from = linkedFrom(page).getByRole("button", { name: new RegExp(`README.*${localName}`) });
    await expect(from).toBeVisible();
    // The remote space's own doc linking to it shows too.
    await expect(linkedFrom(page).getByRole("button", { name: /Index/ })).toBeVisible();
    await page.screenshot({ path: info.outputPath("linked-from-remote.png") });

    // Renamed from its title: links to it follow, in both spaces.
    await title(page).fill("plan v2");
    await title(page).press("Enter");
    await expect(page).toHaveURL(new RegExp(`/s/${remoteId}/files/d/notes/plan%20v2(\\?|$)`));
    await expect.poll(() => read(join(local, "README.md"))).toContain(`[[${remoteName}:notes/plan v2]]`);
    expect(read(join(real, "Index.md"))).toBe("See [[notes/plan v2]].\n");
    // A folder moved: links follow.
    const moved = await page.request.post(`/api/spaces/${remoteId}/move-doc-folder`, {
      data: { from: "notes", to: "plans" },
    });
    expect(moved.ok(), await moved.text()).toBe(true);
    expect(read(join(local, "README.md"))).toContain(`[[${remoteName}:plans/plan v2]]`);
    expect(read(join(real, "Index.md"))).toBe("See [[plans/plan v2]].\n");
    // The space renamed: the local link follows.
    const spaceRenamed = `${remoteName}-2`;
    expect((await page.request.patch(`/api/spaces/${remoteId}`, { data: { name: spaceRenamed } })).ok()).toBe(true);
    expect(read(join(local, "README.md"))).toContain(`[[${spaceRenamed}:plans/plan v2]]`);
    await page.goto(`/s/${localId}/files/d/README`);
    await editor(page).locator(".ms-wiki", { hasText: "plan v2" }).first().click();
    await expect(page).toHaveURL(new RegExp(`/s/${remoteId}/files/d/plans/plan%20v2(\\?|$)`));
    await expect(editor(page)).toContainText("The plan.");

    // And back: a remote doc linking to the local one shows in its Linked from.
    writeFileSync(join(real, "Back.md"), `Back to [[${localName}:README]].\n`);
    await page.goto(`/s/${localId}/files/d/README`);
    await expect(linkedFrom(page).getByRole("button", { name: new RegExp(`Back.*${spaceRenamed}`) })).toBeVisible();
    // A local doc renamed: the remote link follows.
    await title(page).fill("README2");
    await title(page).press("Enter");
    await expect.poll(() => read(join(real, "Back.md"))).toBe(`Back to [[${localName}:README2]].\n`);
  });
});

test.describe("170 Files › All on another host", () => {
  test("folders expand in place, text, an image with its size, other kinds, a symlink out isn't followed, markdown opens in Docs", async ({
    page,
  }, info) => {
    const outside = remoteFolder({ "secret.txt": "top secret\n" });
    const { id, real } = await remoteSpace(page, {
      "README.md": "# Readme\n\nThe readme.\n",
      "src/main.ts": "const x: number = 1;\n",
      "src/deep/er/inner.ts": "export const inner = 2;\n",
      "assets/logo.png": PNG,
      "assets/data.bin": Buffer.from([0, 1, 2, 0]),
      "empty.txt": "",
      ".gitignore": "dist\n",
    });
    symlinkSync(join(outside.path, "secret.txt"), join(real, "link.txt"));
    await page.goto(`/s/${id}/files/docs`);
    await page.getByRole("radiogroup", { name: "Files" }).getByText("All").click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files$`));
    const all = filesTree(page);
    for (const name of ["src", "assets", "README.md", ".gitignore", "empty.txt"])
      await expect(all.getByText(name, { exact: true })).toBeVisible();
    await expect(all.getByText("main.ts", { exact: true })).toHaveCount(0);
    await all.getByRole("button", { name: "src", exact: true }).click();
    await expect(all.getByText("main.ts", { exact: true })).toBeVisible();
    await all.getByRole("button", { name: "deep", exact: true }).click();
    await all.getByRole("button", { name: "er", exact: true }).click();
    await expect(all.getByText("inner.ts", { exact: true })).toBeVisible();
    await page.screenshot({ path: info.outputPath("all.png") });

    await all.getByRole("button", { name: "main.ts", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/all/src/main.ts$`));
    const text = page.locator(".ms-code .ProseMirror");
    await expect(text).toHaveText("const x: number = 1;\n");
    await expect(text).toHaveCSS("font-family", /mono/i);
    await page.reload();
    await expect(text).toHaveText("const x: number = 1;\n");

    await toFiles(page);
    await all.getByRole("button", { name: "assets", exact: true }).click();
    await all.getByRole("button", { name: "logo.png", exact: true }).click();
    const img = page.getByRole("img", { name: "logo.png" });
    await expect(img).toBeVisible();
    await expect.poll(() => img.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBe(2);
    await expect(page.locator(".ms-file-image figcaption")).toHaveText(`2 × 1 · ${PNG.length} B`);
    await page.screenshot({ path: info.outputPath("image.png") });
    const raw = await page.request.get(`/api/spaces/${id}/file/assets/logo.png`);
    expect(Buffer.from(await raw.body()).equals(PNG)).toBe(true);

    await toFiles(page);
    await all.getByRole("button", { name: "data.bin", exact: true }).click();
    await expect(page.getByText("Not text or an image · 4 B")).toBeVisible();
    await toFiles(page);
    await all.getByRole("button", { name: "empty.txt", exact: true }).click();
    await expect(page.getByRole("textbox", { name: "empty.txt" })).toHaveText("");

    await toFiles(page);
    await all.getByRole("button", { name: "link.txt", exact: true }).click();
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
    await expect(page.getByText("top secret")).toHaveCount(0);

    await toFiles(page);
    await all.getByRole("button", { name: "README.md", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/README$`));
    await expect(editor(page)).toContainText("The readme.");
  });
});

test.describe("170 the Site on another host", () => {
  test("Create site, a reload, pages and sub-pages, the permalink in its own tab, Files › Site", async ({
    page,
  }, info) => {
    const { id, real, path, name } = await remoteSpace(page, {});
    await page.goto(`/s/${id}/site`);
    await expect(page.getByText("No site")).toBeVisible();
    await page.getByRole("button", { name: "Create site" }).click();
    await expect(frame(page).getByRole("heading", { name })).toBeVisible();
    expect(read(join(real, "site/index.html"))).toContain(name);
    nothingHere(join(path, "site"));
    await page.screenshot({ path: info.outputPath("site.png") });
    await page.reload();
    await expect(page.getByRole("link", { name: `/site/${id}/` })).toBeVisible();
    await expect(frame(page).getByRole("heading", { name })).toBeVisible();

    writeFileSync(
      join(real, "site/index.html"),
      `<h1>Home</h1><a href="notes/">Notes</a><img alt="logo" src="logo.png">`,
    );
    writeFileSync(join(real, "site/logo.png"), PNG);
    mkdirSync(join(real, "site/notes"));
    writeFileSync(
      join(real, "site/notes/index.html"),
      `<h1>Notes</h1><a href="../">Back</a><a href="more.html">More</a>`,
    );
    writeFileSync(join(real, "site/notes/more.html"), "<h1>More</h1>");
    await page.getByRole("button", { name: "Reload" }).click();
    await expect(frame(page).getByRole("heading", { name: "Home" })).toBeVisible();
    await expect
      .poll(() =>
        frame(page)
          .getByRole("img", { name: "logo" })
          .evaluate((i: HTMLImageElement) => i.naturalWidth),
      )
      .toBe(2);
    await frame(page).getByRole("link", { name: "Notes" }).click();
    await frame(page).getByRole("link", { name: "More" }).click();
    await expect(frame(page).getByRole("heading", { name: "More" })).toBeVisible();
    const [tab] = await Promise.all([
      page.context().waitForEvent("page"),
      page.getByRole("button", { name: "Open full screen" }).click(),
    ]);
    await expect(tab).toHaveURL(new RegExp(`/site/${id}/notes/more.html$`));
    await expect(tab.getByRole("heading", { name: "More" })).toBeVisible();
    await tab.close();

    for (const permalink of [`/site/${id}/`, `/site/${id}`]) {
      await page.goto(permalink);
      await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
      await page.getByRole("link", { name: "Notes" }).click();
      await expect(page).toHaveURL(new RegExp(`/site/${id}/notes/$`));
      await page.getByRole("link", { name: "Back" }).click();
      await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
    }
    expect((await page.request.get(`/site/${id}/nope.html`)).status()).toBe(404);

    await page.goto(`/s/${id}/files/site`);
    const files = filesTree(page);
    await expect(files.getByText("index.html", { exact: true })).toBeVisible();
    await expect(files.getByText("notes", { exact: true })).toBeVisible();
  });

  test("Create site refuses an existing folder, in the dialog and the API", async ({ page }, info) => {
    const { id, real } = await remoteSpace(page, {
      "site/index.html": "<p>mine</p>",
      "docs/a.md": "# a",
      web: "a file",
    });
    await page.goto(`/s/${id}/site`);
    await page.getByRole("button", { name: "Create site" }).click();
    const dialog = page.getByRole("dialog", { name: "Create site" });
    const field = dialog.getByRole("textbox", { name: "Site folder" });
    const create = dialog.getByRole("button", { name: "Create site" });
    await expect(field).toHaveValue("site");
    await expect(dialog.getByText("A folder named site already exists")).toBeVisible();
    await page.screenshot({ path: info.outputPath("existing.png") });
    for (const taken of ["docs", "web", "site"]) {
      await field.fill(taken);
      await expect(create).toBeDisabled();
    }
    for (const bad of ["../out", "/abs", ""]) {
      await field.fill(bad);
      await expect(create).toBeDisabled();
    }
    await field.fill("docs/site");
    await expect(create).toBeEnabled();
    await create.click();
    await expect(page.getByRole("link", { name: `/site/${id}/` })).toBeVisible();
    await expect(frame(page).getByRole("heading")).toBeVisible();
    expect(read(join(real, "site/index.html"))).toBe("<p>mine</p>");
    expect(read(join(real, "docs/a.md"))).toBe("# a");
    expect(read(join(real, "docs/site/index.html"))).toContain("<h1>");
    for (const folder of ["site", "web", "docs/site"]) {
      const again = await page.request.post(`/api/spaces/${id}/site`, { data: { folder } });
      expect(again.status(), folder).toBe(409);
    }
    expect(read(join(real, "site/index.html"))).toBe("<p>mine</p>");
    expect(read(join(real, "web"))).toBe("a file");
  });

  test("a handler writes in the space's folder there, imports a helper, reads back; outside is refused", async ({
    page,
  }) => {
    const { id, real, path } = await remoteSpace(page, { "data/count.txt": "1" });
    const create = await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } });
    expect(create.status(), await create.text()).toBe(201);
    writeFileSync(
      join(real, "site/index.html"),
      `<input aria-label="Path"><button>Write</button><button>Count</button><output></output>
<script>
const out = (r) => r.text().then((t) => (document.querySelector("output").textContent = r.status + " " + t));
document.querySelectorAll("button")[0].onclick = () =>
  fetch("handlers/write", { method: "POST", body: document.querySelector("input").value }).then(out);
document.querySelectorAll("button")[1].onclick = () => fetch("handlers/count", { method: "POST" }).then(out);
</script>`,
    );
    mkdirSync(join(real, "site/handlers/lib"), { recursive: true });
    writeFileSync(join(real, "site/handlers/lib/helper.js"), `export const bump = (n) => String(Number(n) + 1);`);
    writeFileSync(
      join(real, "site/handlers/count.js"),
      `import { bump } from "./lib/helper.js";
export default async ({ files }) => {
  const next = bump(await files.read("data/count.txt"));
  await files.write("data/count.txt", next);
  return { count: next };
};`,
    );
    writeFileSync(
      join(real, "site/handlers/write.js"),
      `export default async ({ request, files }) => {
  const path = await request.text();
  try { await files.write(path, "written"); return { wrote: path }; }
  catch (e) { return new Response(e.message, { status: 403 }); }
};`,
    );
    symlinkSync(HIDDEN, join(real, "out"));
    await page.goto(`/s/${id}/site`);
    const site = frame(page);
    await site.getByRole("button", { name: "Count" }).click();
    await expect(site.getByRole("status")).toHaveText(`200 {"count":"2"}`);
    await site.getByRole("button", { name: "Count" }).click();
    await expect(site.getByRole("status")).toHaveText(`200 {"count":"3"}`);
    expect(read(join(real, "data/count.txt"))).toBe("3");

    const write = async (p: string) => {
      await site.getByRole("textbox", { name: "Path" }).fill(p);
      await site.getByRole("button", { name: "Write" }).click();
    };
    await write("notes/out.txt");
    await expect(site.getByRole("status")).toHaveText(`200 {"wrote":"notes/out.txt"}`);
    expect(read(join(real, "notes/out.txt"))).toBe("written");
    nothingHere(join(path, "notes"));
    for (const outside of ["../escaped.txt", join(VIRT, "abs.txt"), "out/through-link.txt"]) {
      await write(outside);
      await expect(site.getByRole("status")).toHaveText(/^403 /);
    }
    for (const f of ["escaped.txt", "abs.txt", "through-link.txt"]) expect(existsSync(join(HIDDEN, f)), f).toBe(false);
    // A helper changed there is what the next request runs.
    writeFileSync(join(real, "site/handlers/lib/helper.js"), `export const bump = (n) => String(Number(n) + 10);`);
    const next = await page.request.post(`/site/${id}/handlers/count`);
    expect(await next.json()).toEqual({ count: "13" });
    expect((await page.request.post(`/site/${id}/handlers/nope`)).status()).toBe(404);
  });
});

test.describe("170 a remote site's handler and its agent", () => {
  test("agent.send puts a message in the remote space's agent's queue; files.list lists there", async ({ page }) => {
    const { id, real } = await remoteSpace(page, { "data/a.txt": "a", "data/b.txt": "b" });
    expect((await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } })).status()).toBe(201);
    const words = unique("hello from the site");
    mkdirSync(join(real, "site/handlers"), { recursive: true });
    writeFileSync(
      join(real, "site/handlers/ping.js"),
      `export default async ({ files, agent }) => { await agent.send(${JSON.stringify(words)}); return { list: await files.list("data") }; };`,
    );
    const res = await page.request.post(`/site/${id}/handlers/ping`);
    expect(res.status(), await res.text()).toBe(200);
    expect(JSON.stringify(await res.json())).toMatch(/a\.txt.*b\.txt/);
    await page.goto(`/s/${id}`);
    await expect(page.getByText(words).first()).toBeVisible({ timeout: 20_000 });
  });
});

test.describe("170 local spaces still behave the same", () => {
  test("docs, links and a site handler with a helper in a local space", async ({ page }) => {
    const local = localFolder({ "README.md": "# Readme\n\nSee [[docs/SPEC]].\n", "docs/SPEC.md": "Spec.\n" });
    const id = await makeSpace(page, unique("QA Local Same"), local);
    await page.goto(`/s/${id}/files/d/README`);
    const link = editor(page).locator(".ms-wiki", { hasText: "docs/SPEC" });
    await expect(link).not.toHaveClass(/missing/);
    await link.click();
    await expect(editor(page)).toContainText("Spec.");
    await editor(page).click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Edited.");
    await expect.poll(() => read(join(local, "docs/SPEC.md"))).toBe("Spec. Edited.\n");
    await expect(linkedFrom(page).getByRole("button", { name: /README/ })).toBeVisible();
    const moved = await page.request.post(`/api/spaces/${id}/move-doc`, { data: { from: "docs/SPEC", to: "SPEC" } });
    expect(moved.ok(), await moved.text()).toBe(true);
    expect(read(join(local, "README.md"))).toContain("[[SPEC]]");

    expect((await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } })).status()).toBe(201);
    mkdirSync(join(local, "site/handlers"), { recursive: true });
    writeFileSync(join(local, "site/handlers/h.js"), `export const up = (s) => s.toUpperCase();`);
    writeFileSync(
      join(local, "site/handlers/save.js"),
      `import { up } from "./h.js";
export default async ({ request, files }) => { await files.write("out.txt", up(await request.text())); return { ok: await files.read("out.txt") }; };`,
    );
    const res = await page.request.post(`/site/${id}/handlers/save`, { data: "hi" });
    expect(await res.json()).toEqual({ ok: "HI" });
    expect(read(join(local, "out.txt"))).toBe("HI");
    await page.goto(`/site/${id}/`);
    await expect(page.getByRole("heading")).toBeVisible();
  });
});
