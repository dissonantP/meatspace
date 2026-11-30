import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

// QA's flows for the Site bundle (tasks 149, 150, 151), beyond the builder's own in site.e2e.ts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const frame = (page: Page) => page.frameLocator("iframe.ms-site-frame");
const view = (page: Page, name: string) => page.getByRole("region", { name, exact: true });

/** A space with its own folder holding `files`, on `host` (this machine by default). */
async function space(page: Page, files: Record<string, string> = {}, host?: string) {
  const path = join(projectsFixture, unique("site-qa"));
  mkdirSync(path, { recursive: true });
  for (const [file, body] of Object.entries(files)) {
    mkdirSync(join(path, file, ".."), { recursive: true });
    writeFileSync(join(path, file), body);
  }
  const name = unique("Site QA");
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path }, ...(host && { host }) } },
  });
  expect(res.status(), await res.text()).toBe(201);
  return { id: ((await res.json()) as { id: string }).id, path, name };
}

/** Creates the space's site in `folder` through the API. */
async function createSite(page: Page, id: string, folder = "site") {
  const res = await page.request.post(`/api/spaces/${id}/site`, { data: { folder } });
  expect(res.status(), await res.text()).toBe(201);
}

test.describe("149 site serving", () => {
  test("sub-page links work from the permalink, typed with or without its slash", async ({ page }) => {
    const { id, path } = await space(page);
    await createSite(page, id);
    writeFileSync(join(path, "site/index.html"), `<h1>Home</h1><a href="notes/">Notes</a>`);
    mkdirSync(join(path, "site/notes"));
    writeFileSync(join(path, "site/notes/index.html"), `<h1>Notes</h1><a href="../">Back</a>`);
    for (const permalink of [`/site/${id}/`, `/site/${id}`]) {
      await page.goto(permalink);
      await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
      await page.getByRole("link", { name: "Notes" }).click();
      await expect(page).toHaveURL(new RegExp(`/site/${id}/notes/$`));
      await expect(page.getByRole("heading", { name: "Notes" })).toBeVisible();
      await page.getByRole("link", { name: "Back" }).click();
      await expect(page.getByRole("heading", { name: "Home" })).toBeVisible();
    }
  });

  test("logged out, a sub-page's permalink asks for the login, then opens that sub-page", async ({ page, browser }) => {
    const { id, path } = await space(page);
    await createSite(page, id);
    mkdirSync(join(path, "site/notes"));
    writeFileSync(join(path, "site/notes/index.html"), "<h1>Notes</h1>");
    const fresh = await browser.newPage({ storageState: { cookies: [], origins: [] } });
    const sub = new URL(`/site/${id}/notes/`, test.info().project.use.baseURL);
    const res = await fresh.goto(sub.href);
    expect(res?.status()).toBe(401);
    await fresh.getByLabel("Password").fill(process.env.MEATSPACE_E2E_PASSWORD as string);
    await fresh.getByRole("button", { name: "Log in" }).click();
    await expect(fresh.getByRole("heading", { name: "Notes" })).toBeVisible();
    await expect(fresh).toHaveURL(new RegExp(`/site/${id}/notes/$`));
    await fresh.close();
  });

  test("a site set elsewhere in the space's folder is served from there; nothing outside it is", async ({ page }) => {
    const { id, path } = await space(page, { "secret.txt": "secret", "docs/web/index.html": "<h1>Deep</h1>" });
    await createSite(page, id);
    const moved = await page.request.patch(`/api/spaces/${id}`, { data: { settings: { siteFolder: "docs/web" } } });
    expect(moved.ok(), await moved.text()).toBe(true);
    symlinkSync(join(path, "secret.txt"), join(path, "docs/web/link.txt"));
    await page.goto(`/site/${id}/`);
    await expect(page.getByRole("heading", { name: "Deep" })).toBeVisible();
    // (The client resolves ../ and %2e%2e/ before sending, so ..%2f is what reaches the server as is.)
    for (const p of ["../../secret.txt", "%2e%2e/%2e%2e/secret.txt", "..%2f..%2fsecret.txt", "link.txt"])
      expect(await (await page.request.get(`/site/${id}/${p}`)).text(), p).not.toBe("secret");
    expect((await page.request.get(`/site/${id}/..%2f..%2fsecret.txt`)).status()).toBe(404);
    expect((await page.request.get(`/site/${id}/link.txt`)).status()).toBe(404);
  });
});

test.describe("150 site handlers", () => {
  test("a handler writes a file in its space's folder; writing outside it is refused", async ({ page }) => {
    const { id, path } = await space(page);
    await createSite(page, id);
    symlinkSync(projectsFixture, join(path, "out"));
    writeFileSync(
      join(path, "site/index.html"),
      `<input aria-label="Path"><button>Write</button><output></output>
<script>
document.querySelector("button").onclick = async () => {
  const res = await fetch("handlers/write", { method: "POST", body: document.querySelector("input").value });
  document.querySelector("output").textContent = res.status + " " + (await res.text());
};
</script>`,
    );
    mkdirSync(join(path, "site/handlers"));
    writeFileSync(
      join(path, "site/handlers/write.js"),
      `export default async ({ request, files }) => {
  const path = await request.text();
  try { await files.write(path, "written"); return { wrote: path }; }
  catch (e) { return new Response(e.message, { status: 403 }); }
};`,
    );
    writeFileSync(
      join(path, "site/handlers/direct.js"),
      `import { writeFileSync } from "node:fs";
export default () => { writeFileSync(${JSON.stringify(join(path, "direct.txt"))}, "x"); };`,
    );
    await page.goto(`/s/${id}/site`);
    const site = frame(page);
    const write = async (p: string) => {
      await site.getByRole("textbox", { name: "Path" }).fill(p);
      await site.getByRole("button", { name: "Write" }).click();
    };
    await write("notes/out.txt");
    await expect(site.getByRole("status")).toHaveText(`200 {"wrote":"notes/out.txt"}`);
    expect(readFileSync(join(path, "notes/out.txt"), "utf8")).toBe("written");
    for (const outside of ["../escaped.txt", join(projectsFixture, "abs.txt"), "out/through-link.txt"]) {
      await write(outside);
      await expect(site.getByRole("status")).toHaveText(/^403 /);
    }
    expect(() => readFileSync(join(projectsFixture, "escaped.txt"))).toThrow();
    expect(() => readFileSync(join(projectsFixture, "abs.txt"))).toThrow();
    expect(() => readFileSync(join(projectsFixture, "through-link.txt"))).toThrow();
    // Node's own file calls are refused too, even inside the space's folder.
    expect((await page.request.post(`/site/${id}/handlers/direct`)).status()).toBe(500);
    expect(() => readFileSync(join(path, "direct.txt"))).toThrow();
  });

  // The handler messaging the agent is server/src/site/site.flows.test.ts: sites are on this
  // machine only, like Files, and this machine's agent here would be a real Claude.
});

test.describe("151 Site tab", () => {
  test("No site, Create site: the folder is made and the site shows inline; it's still there after a reload", async ({
    page,
  }, info) => {
    const { id, path, name } = await space(page);
    await page.goto(`/s/${id}/site`);
    await expect(page.getByText("No site")).toBeVisible();
    await page.screenshot({ path: info.outputPath("no-site.png") });
    await page.getByRole("button", { name: "Create site" }).click();
    await expect(frame(page).getByRole("heading", { name })).toBeVisible();
    expect(readFileSync(join(path, "site/index.html"), "utf8")).toContain(name);
    await page.screenshot({ path: info.outputPath("site.png") });
    await page.reload();
    await expect(page.getByRole("link", { name: `/site/${id}/` })).toBeVisible();
    await expect(frame(page).getByRole("heading", { name })).toBeVisible();
  });

  test("an existing site/: the dialog marks it existing; Create stays disabled for any folder that's there", async ({
    page,
  }, info) => {
    const { id, path } = await space(page, { "site/index.html": "<p>mine</p>", "docs/a.md": "# a", web: "a file" });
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
    expect(readFileSync(join(path, "site/index.html"), "utf8")).toBe("<p>mine</p>");
    expect(readFileSync(join(path, "docs/a.md"), "utf8")).toBe("# a");
    expect(readFileSync(join(path, "docs/site/index.html"), "utf8")).toContain("<h1>");
    // The API refuses an existing folder too.
    const again = await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } });
    expect(again.status()).toBe(409);
    expect(readFileSync(join(path, "site/index.html"), "utf8")).toBe("<p>mine</p>");
  });

  test("full screen opens the page the site is on; Reload shows a change; the bar fits", async ({ page }, info) => {
    const { id, path } = await space(page);
    await createSite(page, id);
    writeFileSync(join(path, "site/index.html"), `<a href="more.html">More</a>`);
    writeFileSync(join(path, "site/more.html"), "<h1>More</h1>");
    await page.goto(`/s/${id}/site`);
    await frame(page).getByRole("link", { name: "More" }).click();
    await expect(frame(page).getByRole("heading", { name: "More" })).toBeVisible();
    const [tab] = await Promise.all([
      page.context().waitForEvent("page"),
      page.getByRole("button", { name: "Open full screen" }).click(),
    ]);
    await expect(tab).toHaveURL(new RegExp(`/site/${id}/more.html$`));
    await expect(tab.getByRole("heading", { name: "More" })).toBeVisible();
    await tab.close();
    writeFileSync(join(path, "site/more.html"), "<h1>Changed</h1>");
    await page.getByRole("button", { name: "Reload" }).click();
    await expect(frame(page).getByRole("heading", { name: "Changed" })).toBeVisible();
    // The bar and the site fill the tab's width, nothing clipped.
    const bar = await page.locator(".ms-site-bar").boundingBox();
    const site = await page.locator("iframe.ms-site-frame").boundingBox();
    const width = page.viewportSize()?.width as number;
    expect(bar && site).toBeTruthy();
    expect((bar?.x ?? 0) + (bar?.width ?? 0)).toBeLessThanOrEqual(width);
    expect(site?.height ?? 0).toBeGreaterThan(200);
    await page.screenshot({ path: info.outputPath("site-tab.png") });
  });

  test("the site folder in space settings repoints the site, and Files › Site follows it", async ({ page }, info) => {
    const { id, name } = await space(page, { "docs/web/index.html": "<h1>Web</h1>", "docs/web/w.txt": "w" });
    await createSite(page, id);
    await page.goto(`/s/${id}/site`);
    await view(page, name).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    const dialog = page.getByRole("dialog", { name });
    const field = dialog.getByRole("textbox", { name: "Site folder" });
    await expect(field).toHaveValue("site");
    await page.screenshot({ path: info.outputPath("settings.png") });
    // Saved, or said why not, once the field is left.
    await field.fill("../x");
    await field.press("Enter");
    await expect(dialog.getByText(/in the space's folder/)).toBeVisible();
    await field.fill("docs/web");
    await field.press("Enter");
    await expect
      .poll(
        async () =>
          ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { settings: { siteFolder?: string } })
            .settings.siteFolder,
      )
      .toBe("docs/web");
    await page.keyboard.press("Escape");
    await expect(frame(page).getByRole("heading", { name: "Web" })).toBeVisible();
    await page.goto(`/s/${id}/files/site`);
    const tree = page.getByRole("navigation", { name: "Files" });
    await expect(tree.getByText("w.txt")).toBeVisible();
    await page.screenshot({ path: info.outputPath("files-site.png") });
  });

  test("Files › Site on a space without a site: No site with Create site", async ({ page }) => {
    const { id, path } = await space(page);
    await page.goto(`/s/${id}/files/site`);
    await expect(page.getByText("No site")).toBeVisible();
    await page.getByRole("button", { name: "Create site" }).click();
    await expect(page.getByRole("navigation", { name: "Files" }).getByText("index.html")).toBeVisible();
    expect(readFileSync(join(path, "site/index.html"), "utf8")).toContain("<h1>");
  });
});
