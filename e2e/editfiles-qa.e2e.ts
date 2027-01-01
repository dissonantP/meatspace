import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_HOST, projectsFixture } from "../playwright.config";

// QA's flows for tasks 181 (edit any text file in Files, with syntax highlighting) and 182 (folder
// fields typed as a path), beyond the builder's own in files, remote-files, space-settings and login.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");
// Long flows, several files and dialogs each.
test.slow();

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const SAMPLES: Record<string, string> = {
  "site/index.html": '<!doctype html>\n<h1 class="big">Home</h1>\n<script>const x = 1;</script>\n',
  "site/style.css": "body { color: red; }\n",
  "src/app.js": "const a = 'b';\nfunction f() { return 1; }\n",
  "src/app.ts": "export const n: number = 2;\n",
  "data/conf.json": '{ "key": true, "n": 3 }\n',
  "data/conf.yaml": "key: value\nlist:\n  - one\n",
  "Odd #1.md": "# not a doc\n\n**bold**\n",
  "bin/run.sh": '#!/bin/sh\nif [ -n "$1" ]; then echo hi; fi\n',
  "py/main.py": "def main():\n    return 'x'\n",
  "notes.txt": "if (x) return 1;\n",
  "README.md": "# Readme\n\nHello.\n",
  "blob.bin": "\u0000\u0001\u0002binary",
};

/** A space on `host` (this machine by default) with an Existing folder holding `files`. */
async function space(page: Page, files: Record<string, string | Buffer> = SAMPLES, host?: string) {
  const path = join(projectsFixture, unique("editqa"));
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(path, file, ".."), { recursive: true });
    writeFileSync(join(path, file), body);
  }
  mkdirSync(path, { recursive: true });
  const name = unique("EditQA");
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path }, ...(host && { host }) } },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { id: string }).id, path, name };
}

/** The open space's settings, from its title's ⋯. */
async function openSettings(page: Page, name: string) {
  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
}

const settingsOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { settings: Record<string, unknown> }).settings;
const code = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
const text = (url: string) => url.split("/").map(encodeURIComponent).join("/");

for (const host of [undefined, FAKE_HOST]) {
  const where = host ? "on another host" : "on this machine";

  test(`181 API ${where}: text with ETag, If-Match required, stale refused, binary 415 and untouched`, async ({
    page,
  }, info) => {
    test.skip(info.project.name !== "laptop", "API only once");
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d]);
    const { id, path } = await space(page, { ...SAMPLES, "latin1.txt": latin1, "img.dat": png }, host);
    const url = `/api/spaces/${id}/text/${text("site/index.html")}`;
    const got = await page.request.get(url);
    expect(got.status()).toBe(200);
    const etag = got.headers().etag as string;
    expect(etag).toBeTruthy();
    expect(((await got.json()) as { text: string }).text).toBe(SAMPLES["site/index.html"]);

    // No If-Match: refused, nothing written.
    const bare = await page.request.put(url, { data: { text: "nope" } });
    expect(bare.status()).toBe(428);
    // A wrong version: 412, nothing written.
    const wrong = await page.request.put(url, { data: { text: "nope" }, headers: { "if-match": '"bogus"' } });
    expect(wrong.status()).toBe(412);
    expect(readFileSync(join(path, "site/index.html"), "utf8")).toBe(SAMPLES["site/index.html"]);
    // The right version: written, new ETag; the old one is then stale.
    const ok = await page.request.put(url, { data: { text: "<p>new</p>\n" }, headers: { "if-match": etag } });
    expect(ok.status(), await ok.text()).toBe(200);
    expect(readFileSync(join(path, "site/index.html"), "utf8")).toBe("<p>new</p>\n");
    expect(ok.headers().etag).not.toBe(etag);
    const again = await page.request.put(url, { data: { text: "late" }, headers: { "if-match": etag } });
    expect(again.status()).toBe(412);
    expect(readFileSync(join(path, "site/index.html"), "utf8")).toBe("<p>new</p>\n");

    // Not text: 415 on read and write, bytes untouched, whatever version is given.
    for (const [file, bytes] of [
      ["blob.bin", Buffer.from(SAMPLES["blob.bin"] as string)],
      ["latin1.txt", latin1],
      ["img.dat", png],
    ] as const) {
      const u = `/api/spaces/${id}/text/${text(file)}`;
      expect((await page.request.get(u)).status(), file).toBe(415);
      for (const v of ['"absent"', '"bogus"', etag]) {
        const w = await page.request.put(u, { data: { text: "overwritten" }, headers: { "if-match": v } });
        expect(w.status(), `${file} ${v}`).toBe(415);
      }
      expect(readFileSync(join(path, file)).equals(bytes), file).toBe(true);
    }

    // Outside the space's folder: refused.
    for (const evil of ["..%2F..%2Fetc%2Fpasswd", "%2E%2E/%2E%2E/etc/passwd"]) {
      const r = await page.request.get(`/api/spaces/${id}/text/${evil}`);
      expect(r.status(), evil).toBeGreaterThanOrEqual(400);
      expect(await r.text()).not.toContain("root:");
    }
    // A missing file is a 404, not a server error.
    expect((await page.request.get(`/api/spaces/${id}/text/nope.txt`)).status()).toBe(404);
  });
}

test("181 every language highlighted, edits saved and kept on reload; Markdown docs keep the doc editor", async ({
  page,
}, info) => {
  const { id, path } = await space(page);
  const expected: [string, string, string][] = [
    ["site/index.html", "hljs-name", "h1"],
    ["site/style.css", "hljs-selector-tag", "body"],
    ["src/app.js", "hljs-keyword", "const"],
    ["src/app.ts", "hljs-keyword", "export"],
    ["data/conf.json", "hljs-attr", '"key"'],
    ["data/conf.yaml", "hljs-attr", "key:"],
    ["bin/run.sh", "hljs-keyword", "if"],
    ["py/main.py", "hljs-keyword", "def"],
  ];
  for (const [file, cls, token] of expected) {
    await page.goto(`/s/${id}/files/all/${text(file)}`);
    const box = code(page, file.split("/").pop() as string);
    await expect(box, file).toHaveText(SAMPLES[file] as string);
    await expect(box.locator(`.${cls}`).first(), file).toHaveText(token);
  }
  // HTML's embedded script is highlighted as JS too.
  await page.goto(`/s/${id}/files/all/site/index.html`);
  await expect(code(page, "index.html").locator(".hljs-keyword", { hasText: "const" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("html.png") });

  // Plain text: no tokens.
  await page.goto(`/s/${id}/files/all/notes.txt`);
  await expect(code(page, "notes.txt")).toHaveText(SAMPLES["notes.txt"] as string);
  await expect(code(page, "notes.txt").locator("[class*=hljs]")).toHaveCount(0);

  // Edit python: Enter, a pasted block of lines, then reload.
  await page.goto(`/s/${id}/files/all/py/main.py`);
  const py = code(page, "main.py");
  await expect(py).toHaveText(SAMPLES["py/main.py"] as string);
  await py.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("print(1)");
  await page.keyboard.press("Enter");
  await page.evaluate(() => {
    const dt = new DataTransfer();
    dt.setData("text/plain", "a = 1\nb = 2\n");
    document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true }));
  });
  const want = `${SAMPLES["py/main.py"]}print(1)\na = 1\nb = 2\n`;
  await expect.poll(() => readFileSync(join(path, "py/main.py"), "utf8")).toBe(want);
  await expect(page.getByText("Saved")).toBeVisible();
  await page.reload();
  await expect(code(page, "main.py")).toHaveText(want);
  await expect(code(page, "main.py").locator(".hljs-built_in", { hasText: "print" })).toBeVisible();

  // A binary file isn't editable, and stays as it was.
  await page.goto(`/s/${id}/files/all/blob.bin`);
  await expect(page.getByText(/Not text or an image/)).toBeVisible();
  await expect(page.getByRole("textbox", { name: "blob.bin" })).toHaveCount(0);
  expect(readFileSync(join(path, "blob.bin"), "utf8")).toBe(SAMPLES["blob.bin"]);

  // README.md in All opens the doc editor, not the code editor.
  await page.goto(`/s/${id}/files/all`);
  // /files/all with nothing open is the tab's start, which opens where it was left.
  await page.getByRole("radiogroup", { name: "Files" }).getByText("All", { exact: true }).click();
  const all = page.getByRole("navigation", { name: "Files" });
  // A narrow pane comes back to the file last open, its list behind the arrow.
  const back = page.getByRole("button", { name: "All files" });
  await expect(back.or(all).first()).toBeVisible();
  if (await back.isVisible()) await back.click();
  await all.getByRole("button", { name: "README.md", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/files/d/README$`));
  await expect(page.locator(".ms-doc .ProseMirror")).toContainText("Hello.");
  await expect(page.locator(".ms-code")).toHaveCount(0);
});

test("181 a long line and a long file: nothing cut off, the end reachable", async ({ page }, info) => {
  const long = `<p>${"word ".repeat(80)}END</p>\n`;
  const many = Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n");
  const { id } = await space(page, { "long.html": long, "many.txt": `${many}\nLAST\n` });
  await page.goto(`/s/${id}/files/all/long.html`);
  const box = code(page, "long.html");
  await expect(box).toHaveText(long);
  await page.screenshot({ path: info.outputPath("long.png"), fullPage: true });
  // The end of the long line is on screen or can be scrolled to.
  const end = box.getByText("END", { exact: false });
  await end.scrollIntoViewIfNeeded();
  await expect(end).toBeInViewport();
  await page.goto(`/s/${id}/files/all/many.txt`);
  const last = code(page, "many.txt").getByText("LAST");
  await last.scrollIntoViewIfNeeded();
  await expect(last).toBeInViewport();
  await page.screenshot({ path: info.outputPath("many.png") });
});

test("181 CRLF and an empty file are edited without changing what wasn't touched", async ({ page }) => {
  const { id, path } = await space(page, { "win.txt": "one\r\ntwo\r\n", "empty.js": "" });
  await page.goto(`/s/${id}/files/all/empty.js`);
  const box = code(page, "empty.js");
  await expect(box).toBeVisible();
  await box.click();
  await page.keyboard.type("let x = 1;");
  await expect.poll(() => readFileSync(join(path, "empty.js"), "utf8")).toBe("let x = 1;");
  await expect(box.locator(".hljs-keyword")).toHaveText("let");

  const read = await page.request.get(`/api/spaces/${id}/text/win.txt`);
  expect(((await read.json()) as { text: string }).text, "CR kept on read").toBe("one\r\ntwo\r\n");
  await page.goto(`/s/${id}/files/all/win.txt`);
  const win = code(page, "win.txt");
  await expect(win).toContainText("two");
  await win.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("three");
  await expect.poll(() => readFileSync(join(path, "win.txt"), "utf8")).toContain("three");
  expect(readFileSync(join(path, "win.txt"), "utf8")).toBe("one\r\ntwo\r\nthree");
});

test("181 Files › Site: edit the site's page; a stale save says why and Reload", async ({ page }, info) => {
  // A Site on another host needs its Meatspace client, which the fake host hasn't.
  const { id, path } = await space(page, {});
  expect((await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } })).status()).toBe(201);
  writeFileSync(join(path, "site/index.html"), "<h1>Home</h1>\n");
  await page.goto(`/s/${id}/files/site`);
  await page.getByRole("button", { name: "index.html", exact: true }).click();
  const box = code(page, "index.html");
  await expect(box).toHaveText("<h1>Home</h1>\n");
  await expect(box.locator(".hljs-name").first()).toHaveText("h1");
  await box.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("<p>remote</p>");
  await expect.poll(() => readFileSync(join(path, "site/index.html"), "utf8")).toBe("<h1>Home</h1>\n<p>remote</p>");
  await expect(page.getByText("Saved")).toBeVisible();
  // Changed there meanwhile: refused, nothing overwritten, Reload shows theirs.
  writeFileSync(join(path, "site/index.html"), "<h1>Theirs</h1>\n");
  await page.keyboard.type("!");
  await expect(page.getByText(/has changed since it was loaded/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("stale.png") });
  await page.waitForTimeout(1500);
  expect(readFileSync(join(path, "site/index.html"), "utf8")).toBe("<h1>Theirs</h1>\n");
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(box).toHaveText("<h1>Theirs</h1>\n");
  // And the served site shows the saved page.
  await page.goto(`/s/${id}/site`);
  await expect(page.frameLocator("iframe.ms-site-frame").getByRole("heading", { name: "Theirs" })).toBeVisible();
});

// 182

const picker = (page: Page) => page.getByRole("dialog", { name: /folder/i });

test("182 space settings: Folder and Site folder typed, spaces and all; saved on Enter or leaving, never half-typed", async ({
  page,
}, info) => {
  const folder = join(projectsFixture, unique("with space"), "my folder");
  mkdirSync(join(folder, "web site"), { recursive: true });
  const { id, name } = await space(page, {});
  expect((await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } })).status()).toBe(201);
  await page.goto(`/s/${id}`);
  await openSettings(page, name);
  const dialog = page.getByRole("dialog").filter({ has: page.getByRole("textbox", { name: "Folder", exact: true }) });
  const field = dialog.getByRole("textbox", { name: "Folder", exact: true });
  await field.click();
  await expect(picker(page)).toHaveCount(0);
  await field.fill("");
  await field.pressSequentially(folder.slice(0, -4), { delay: 20 });
  await page.waitForTimeout(1500);
  expect(await settingsOf(page, id)).not.toMatchObject({ folder: { path: folder.slice(0, -4) } });
  await field.pressSequentially(folder.slice(-4));
  await field.press("Tab");
  await expect.poll(() => settingsOf(page, id)).toMatchObject({ folder: { kind: "existing", path: folder } });
  await expect(field).toHaveValue(folder);
  await page.screenshot({ path: info.outputPath("settings.png") });

  const site = dialog.getByRole("textbox", { name: "Site folder" });
  await site.click();
  await expect(picker(page)).toHaveCount(0);
  await site.fill("web site");
  await page.waitForTimeout(1500);
  expect((await settingsOf(page, id)).siteFolder).toBe("site");
  await site.press("Enter");
  await expect.poll(async () => (await settingsOf(page, id)).siteFolder).toBe("web site");
  // Only the button opens the picker.
  await dialog.getByRole("button", { name: "Browse…" }).first().click();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press("Escape");
  // Kept after a reload.
  await page.reload();
  await openSettings(page, name);
  await expect(page.getByRole("textbox", { name: "Folder", exact: true })).toHaveValue(folder);
  await expect(page.getByRole("textbox", { name: "Site folder" })).toHaveValue("web site");
});

test("182 New space: Existing folder and New worktree repo typed, with a space in the path", async ({ page }, info) => {
  const folder = join(projectsFixture, unique("exist ing"));
  mkdirSync(folder, { recursive: true });
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
  const form = page.getByRole("dialog", { name: "New space" });
  const name = unique("QA typed");
  await form.getByRole("textbox", { name: "Name" }).fill(name);
  await form.getByText("Existing folder").click();
  const field = form.getByRole("textbox", { name: "Folder", exact: true });
  await field.click();
  await expect(picker(page)).toHaveCount(0);
  await field.pressSequentially(folder);
  await page.screenshot({ path: info.outputPath("new-space.png") });
  await form.getByRole("button", { name: "Create" }).click();
  await expect(form).toBeHidden();
  type Tree = { name: string; settings: Record<string, unknown>; children: Tree[] };
  const flat = (t: Tree): Tree[] => [t, ...t.children.flatMap(flat)];
  const made = flat(await (await page.request.get("/api/spaces")).json()).find((s) => s.name === name);
  expect(made?.settings).toMatchObject({ folder: { kind: "existing", path: folder } });

  // New worktree: the Repo field is typed too.
  await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
  await form.getByText("New worktree").click();
  const repo = form.getByRole("textbox", { name: "Repo" });
  await repo.click();
  await expect(picker(page)).toHaveCount(0);
  await repo.fill("/some path/repo");
  await expect(repo).toHaveValue("/some path/repo");
  await form.getByRole("button", { name: "Browse…" }).click();
  await expect(picker(page)).toBeVisible();
});

/** A space, and a folder of its own to type as a path. */
async function spaceAndFolder(page: Page) {
  const folder = mkdtempSync(join(projectsFixture, "meatspace qa term "));
  const res = await page.request.post("/api/spaces", { data: { name: unique("QA term") } });
  return { folder, sp: (await res.json()) as { id: string } };
}

test("182 a command task's folder is typed on New task, then edited: never saved half-typed", async ({ page }) => {
  const { folder, sp } = await spaceAndFolder(page);
  await page.goto(`/s/${sp.id}/tasks`);
  await page.getByRole("button", { name: "New schedule" }).click();
  const nt = page.getByRole("dialog", { name: "New schedule" });
  const taskName = unique("QA task");
  await nt.getByLabel("Name").fill(taskName);
  await nt.getByRole("radio", { name: "Command" }).check();
  await nt.getByRole("textbox", { name: "Command" }).fill("pwd");
  const tf = nt.getByRole("textbox", { name: "Folder", exact: true });
  await tf.click();
  await expect(picker(page)).toHaveCount(0);
  await tf.fill(folder);
  await nt.getByRole("textbox", { name: "Schedule" }).fill("0 7 * * *");
  await nt.getByRole("button", { name: "Create" }).click();
  await expect(nt).toBeHidden();
  type Task = { id: string; name: string; action: { cwd?: string } };
  const tasks = async () =>
    ((await (await page.request.get(`/api/tasks?space=${sp.id}`)).json()) as Task[]).find((t) => t.name === taskName);
  await expect.poll(async () => (await tasks())?.action.cwd).toBe(folder);

  await page.getByRole("row", { name: `Edit ${taskName}` }).click();
  const edit = page.getByRole("dialog", { name: taskName });
  const ef = edit.getByRole("textbox", { name: "Folder", exact: true });
  await expect(ef).toHaveValue(folder);
  // Every save the dialog sends while the folder is being typed.
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.url().includes("/api/tasks/") && r.method() !== "GET") sent.push(r.postData() ?? "");
  });
  await ef.fill("");
  // On the way to the task's own folder, paused at its parent (which is a folder too), still in the field.
  await ef.pressSequentially(projectsFixture, { delay: 50 });
  await page.waitForTimeout(2000);
  expect((await tasks())?.action.cwd, "half-typed folder saved while still typing").toBe(folder);
  expect(
    sent.filter((b) => b.includes('"cwd"')),
    "half-typed folder sent while still typing",
  ).toEqual([]);
});

test("182 Admin › Spaces folder is typed and saved once left; Browse opens the picker", async ({ page }) => {
  const before = ((await (await page.request.get("/api/settings/spaces-root")).json()) as { path: string }).path;
  // A space with a folder made in the root keeps it allowed, so it can be put back.
  const made = { name: unique("Stays"), settings: { folder: { kind: "auto" } } };
  expect((await page.request.post("/api/spaces", { data: made })).ok()).toBe(true);
  await page.goto("/admin/general");
  const field = page.getByRole("textbox", { name: "Spaces folder" });
  await field.click();
  await expect(picker(page)).toHaveCount(0);
  const typed = mkdtempSync(join(projectsFixture, "qa spaces "));
  await field.fill(typed.slice(0, -2));
  await page.waitForTimeout(1500);
  expect(((await (await page.request.get("/api/settings/spaces-root")).json()) as { path: string }).path).toBe(before);
  await field.fill(typed);
  await field.press("Enter");
  await expect
    .poll(async () => ((await (await page.request.get("/api/settings/spaces-root")).json()) as { path: string }).path)
    .toBe(typed);
  await page.getByRole("region", { name: "New spaces" }).getByRole("button", { name: "Browse…" }).click();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press("Escape");
  // Put back, so other tests' Auto folders land where they did (it may not have been made yet).
  mkdirSync(before, { recursive: true });
  const back = await page.request.put("/api/settings/spaces-root", { data: { path: before } });
  expect(back.ok(), await back.text()).toBe(true);
});

test("181 re-check: CRLF kept through Enter, a reload and a second edit; a stale CRLF save is still refused", async ({
  page,
}) => {
  const { id, path } = await space(page, { "win.py": "a = 1\r\nb = 2\r\n", "mixed.txt": "lf\ncrlf\r\n" });
  const file = join(path, "win.py");
  await page.goto(`/s/${id}/files/all/win.py`);
  const box = code(page, "win.py");
  await expect(box).toContainText("b = 2");
  await expect(box.locator(".hljs-number").first()).toHaveText("1");
  await box.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("c = 3");
  await page.keyboard.press("Enter");
  await page.keyboard.type("d");
  await expect.poll(() => readFileSync(file, "utf8")).toBe("a = 1\r\nb = 2\r\nc = 3\r\nd");
  // A reload loads it again and the next edit keeps the CRs too.
  await page.reload();
  await expect(box).toContainText("c = 3");
  await box.click();
  await page.keyboard.press("ControlOrMeta+Home");
  await page.keyboard.type("# ");
  await expect.poll(() => readFileSync(file, "utf8")).toBe("# a = 1\r\nb = 2\r\nc = 3\r\nd");
  await expect(page.getByText("Saved")).toBeVisible();
  // Changed on disk: refused, not overwritten.
  writeFileSync(file, "theirs\r\n");
  await page.keyboard.type("x");
  await expect(page.getByText(/has changed since it was loaded/)).toBeVisible();
  expect(readFileSync(file, "utf8")).toBe("theirs\r\n");

  // Mixed endings: recorded (an editor normalizing them is common), not asserted beyond saving.
  await page.goto(`/s/${id}/files/all/mixed.txt`);
  const mixed = code(page, "mixed.txt");
  await expect(mixed).toContainText("crlf");
  await mixed.click();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.type("end");
  await expect.poll(() => readFileSync(join(path, "mixed.txt"), "utf8")).toContain("end");
  test
    .info()
    .annotations.push({ type: "mixed", description: JSON.stringify(readFileSync(join(path, "mixed.txt"), "utf8")) });
});

test("182 re-check: an existing task's Folder saves on Tab, Enter and Close; not while typing", async ({ page }) => {
  const [a, b, c] = ["qa task a ", "qa task b ", "qa task c "].map((p) => mkdtempSync(join(projectsFixture, p)));
  const res = await page.request.post("/api/spaces", { data: { name: unique("QA tf") } });
  const sp = (await res.json()) as { id: string };
  const name = unique("QA tf task");
  const made = await page.request.post("/api/tasks", {
    data: { name, spaceId: sp.id, schedule: "0 7 * * *", action: { kind: "process", command: "pwd", cwd: a } },
  });
  expect(made.ok(), await made.text()).toBe(true);
  type Task = { name: string; action: { cwd?: string } };
  const cwd = async () =>
    ((await (await page.request.get(`/api/tasks?space=${sp.id}`)).json()) as Task[]).find((t) => t.name === name)
      ?.action.cwd;
  await page.goto(`/s/${sp.id}/tasks`);
  const open = async () => {
    await page.getByRole("row", { name: `Edit ${name}` }).click();
    const d = page.getByRole("dialog", { name });
    return { d, f: d.getByRole("textbox", { name: "Folder", exact: true }) };
  };
  let { d, f } = await open();
  await expect(f).toHaveValue(a);
  await f.click();
  await expect(picker(page)).toHaveCount(0);
  await f.fill(projectsFixture);
  await page.waitForTimeout(2000);
  expect(await cwd(), "saved while typing").toBe(a);
  await f.fill(b);
  await f.press("Tab");
  await expect.poll(cwd).toBe(b);
  await f.fill(c);
  await f.press("Enter");
  await expect.poll(cwd).toBe(c);
  await expect(d).toBeVisible();
  // Typed, then Close straight away: what's typed is saved, not lost.
  await f.fill(a);
  await d.getByRole("button", { name: "Close" }).click();
  await expect(d).toBeHidden();
  await expect.poll(cwd).toBe(a);
  // Reopened, it shows the saved folder; Browse opens the picker.
  ({ d, f } = await open());
  await expect(f).toHaveValue(a);
  await d.getByRole("button", { name: "Browse…" }).click();
  await expect(picker(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(picker(page)).toHaveCount(0);
  // A command typed in the same dialog still saves as you type.
  await d.getByRole("textbox", { name: "Command" }).fill("echo hi");
  await expect
    .poll(
      async () =>
        (
          (await (await page.request.get(`/api/tasks?space=${sp.id}`)).json()) as {
            name: string;
            action: { command?: string };
          }[]
        ).find((t) => t.name === name)?.action.command,
    )
    .toBe("echo hi");
  expect(await cwd()).toBe(a);
});
