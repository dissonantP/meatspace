import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_HOST, projectsFixture, withHc } from "../playwright.config";

// QA for tasks 191 (a pane beside the chat on wide screens), 192 (installable), 193 (no wordmark in the
// top bar), 194 (the navigator dragged narrow), 196 (Spaces folder's explanation) and 197 (MEATSPACE=1 in
// every agent session). 195 (set-password without a restart) changes the server's secret, which logs
// out every other test, so it's checked by hand and by server/src/auth/store.test.ts.

test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;

/** A space on the fake host with a folder holding a doc in a subfolder. */
async function repoSpace(page: Page, settings: Record<string, unknown> = {}) {
  const name = unique("Pane");
  const path = join(projectsFixture, name.replace(/\s/g, "-"));
  mkdirSync(join(path, "docs"), { recursive: true });
  writeFileSync(join(path, "README.md"), "# Top readme\n");
  writeFileSync(join(path, "docs", "deep.md"), "# Deep doc\n\nInside docs.\n");
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path }, ...settings } },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return { id: ((await res.json()) as { id: string }).id, name, path };
}

const side = (page: Page) => page.getByRole("region", { name: "Beside the chat" });
const sideStrip = (page: Page) => page.getByRole("tablist", { name: "Beside the chat" });
const spaceStrip = (page: Page) => page.getByRole("tablist", { name: "Space", exact: true });
const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });

async function say(page: Page, text: string) {
  await page.getByRole("textbox", { name: /^Message/ }).fill(text);
  await page.keyboard.press("Control+Enter");
}

test.describe("191 the pane beside the chat", () => {
  test.skip(({ viewport }) => viewport?.width !== 1440, "one project; sizes are set per test");
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.removeItem("meatspace.sideTab");
      localStorage.removeItem("meatspace.sideWidth");
      localStorage.removeItem("meatspace.navigatorWidth");
    });
  });

  test("shows on wide screens only, with every tab but Chat, Summary first picked", async ({ page }) => {
    const { id } = await repoSpace(page);
    for (const [width, height, shown] of [
      [1440, 900, false],
      [1920, 1080, true],
      [2560, 1080, true],
      [3440, 1440, true],
    ] as const) {
      await page.setViewportSize({ width, height });
      await page.goto(`/s/${id}`);
      await expect(page.getByRole("tabpanel", { name: "Chat" })).toBeVisible();
      if (!shown) {
        await expect(side(page)).toHaveCount(0);
        continue;
      }
      await expect(sideStrip(page).getByRole("tab")).toHaveText([
        "Tasks",
        "Files",
        "Site",
        "Terminals",
        "Workflows",
        "Subspaces",
        "Summary",
      ]);
      await expect(sideStrip(page).getByRole("tab", { name: "Summary", selected: true })).toBeVisible();
    }
  });

  test("a doc opened beside the chat stays there while chatting, and the URL stays the chat's", async ({ page }) => {
    await page.setViewportSize({ width: 2560, height: 1080 });
    const { id } = await repoSpace(page);
    await page.goto(`/s/${id}`);
    await sideStrip(page).getByRole("tab", { name: "Files" }).click();
    await side(page).getByRole("button", { name: "docs", exact: true }).click();
    await side(page).getByRole("button", { name: "deep.md", exact: true }).click();
    await expect(side(page)).toContainText("Inside docs.");
    await expect(page).toHaveURL(new RegExp(`/s/${id}$`));
    await say(page, "hello pane");
    await expect(page.getByRole("tabpanel", { name: "Chat" })).toContainText("echo: hello pane");
    await expect(side(page)).toContainText("Inside docs.");
    // The space's own Files tab has its own place.
    await spaceStrip(page).getByRole("tab", { name: "Files" }).click();
    await expect(side(page)).toHaveCount(0);
    await expect(page.getByRole("tabpanel", { name: "Files" })).not.toContainText("Inside docs.");
  });

  test("a terminal opened beside the chat runs, and the pane's tab is kept after a reload", async ({ page }) => {
    test.skip(!withHc, "no herdr-core");
    await page.setViewportSize({ width: 2560, height: 1080 });
    const { id } = await repoSpace(page);
    await page.goto(`/s/${id}`);
    await sideStrip(page).getByRole("tab", { name: "Terminals" }).click();
    await side(page).getByRole("button", { name: "New terminal" }).click();
    // Typed only once the shell has shown its prompt, so it isn't lost while the terminal attaches.
    await expect(side(page).getByTestId("terminal-text")).toContainText("$");
    await side(page).getByTestId("terminal").click();
    await page.keyboard.type("echo side-$((40+2))\n");
    await expect(side(page).getByTestId("terminal-text")).toContainText("side-42");
    await page.reload();
    await expect(sideStrip(page).getByRole("tab", { name: "Terminals", selected: true })).toBeVisible();
    await expect(side(page).getByTestId("terminal-text")).toContainText("side-42");
  });

  test("dragged as wide as it goes, the space's own tabs can still all be clicked", async ({ page }) => {
    await page.setViewportSize({ width: 1920, height: 1000 });
    const { id } = await repoSpace(page);
    await page.goto(`/s/${id}`);
    const edge = await side(page).locator(".ms-side-grab").boundingBox();
    if (!edge) throw new Error("no edge");
    const y = edge.y + edge.height / 2;
    await page.mouse.move(edge.x + edge.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(0, y, { steps: 8 });
    await page.mouse.up();
    // Narrower than its tabs, the space's strip fades at its end and scrolls sideways (as at a tablet's
    // width); scrolled to, each tab is the thing under the pointer, not covered by the pane.
    await expect(spaceStrip(page)).toHaveAttribute("data-hidden", "end");
    for (const name of ["Files", "Site", "Terminals", "Workflows", "Subspaces", "Summary"]) {
      const tab = spaceStrip(page).getByRole("tab", { name });
      await tab.scrollIntoViewIfNeeded();
      const box = await tab.boundingBox();
      if (!box) throw new Error(`no ${name} tab`);
      const hit = await page.evaluate(
        ([x, y]) => document.elementFromPoint(x, y)?.closest("[role=tablist]")?.getAttribute("aria-label"),
        [box.x + box.width / 2, box.y + box.height / 2],
      );
      expect(hit, `${name} in the space's strip`).toBe("Space");
    }
  });

  test("never on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const { id } = await repoSpace(page);
    await page.goto(`/s/${id}`);
    await expect(page.getByRole("tabpanel", { name: "Chat" })).toBeVisible();
    await expect(side(page)).toHaveCount(0);
  });
});

test.describe("192 installable", () => {
  test.skip(({ viewport }) => viewport?.width !== 1440, "one project; sizes are set per test");
  test("the worker registered on every load doesn't turn push on", async ({ page }) => {
    await page.goto("/admin/notifications");
    await page.evaluate(() => navigator.serviceWorker.ready);
    expect(await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration("/")))).toBe(true);
    await page.reload();
    await expect(
      page.locator(".ms-admin-section").getByRole("switch", { name: "Push notifications" }),
    ).not.toBeChecked();
  });

  test("the manifest is fetched with the login cookie, so a login proxy in front doesn't redirect it (200)", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("crossorigin", "use-credentials");
  });

  test("its files load logged out", async ({ playwright, baseURL }) => {
    const anon = await playwright.request.newContext({ baseURL });
    for (const path of ["/manifest.webmanifest", "/sw.js", "/icon-192.png", "/icon-512.png", "/apple-touch-icon.png"])
      expect((await anon.get(path)).status(), path).toBe(200);
    await anon.dispose();
  });
});

test.describe("193 no wordmark in the top bar", () => {
  test.skip(({ viewport }) => ![1440, 375].includes(viewport?.width ?? 0), "laptop and phone");
  test("the App has none", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: /^Toggle spaces sidebar/ })).toBeVisible();
    await expect(page.getByText("meatspace", { exact: true })).toHaveCount(0);
  });

  test.describe("logged out", () => {
    test.use({ storageState: { cookies: [], origins: [] } });
    test("the login page keeps it", async ({ page }) => {
      await page.goto("/");
      await expect(page.getByRole("button", { name: /Log in/i })).toBeVisible();
      await expect(page.getByText("meatspace", { exact: true })).toBeVisible();
    });
  });
});

test.describe("194 the navigator dragged narrow, on a touch screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1024, height: 768 } });
  /** Two spaces in a navigator 200px wide, the first one open; returns their names and rows. */
  async function narrowRows(page: Page) {
    const name = `Meat ${Date.now().toString(36).slice(-3)}`;
    const other = `Herd ${Date.now().toString(36).slice(-3)}`;
    const ids = [];
    for (const n of [name, other]) {
      const res = await page.request.post("/api/spaces", { data: { name: n } });
      ids.push(((await res.json()) as { id: string }).id);
    }
    await page.goto("/");
    await page.evaluate(() => localStorage.setItem("meatspace.navigatorWidth", "200"));
    await page.goto(`/s/${ids[0]}`);
    await expect.poll(async () => Math.round((await navigator(page).boundingBox())?.width ?? 0)).toBe(200);
    const row = (n: string) =>
      navigator(page).locator(".ms-row", { has: page.getByRole("button", { name: n, exact: true }) });
    return { name, other, row };
  }

  test("every row keeps its ⋯; modes are named icons", async ({ page }, info) => {
    test.skip(info.project.name !== "laptop");
    const { name, other, row } = await narrowRows(page);
    // A touch screen can't hover.
    await expect(row(name).getByRole("button", { name: "More" })).toBeVisible();
    await expect(row(other).getByRole("button", { name: "More" })).toBeVisible();
    await expect(navigator(page).locator(".ms-search kbd")).toBeHidden();
    const modes = navigator(page).getByRole("radiogroup", { name: "Navigator mode" });
    for (const mode of ["Folders", "Pinned"]) await expect(modes.getByTitle(mode, { exact: true })).toHaveCount(1);
    for (const mode of ["Folders", "Pinned"]) await expect(modes).not.toContainText(mode);
  });

  // A real fault (task 551's log): at 200px on touch, short names are cut off. Drop `fail` once fixed.
  test.fail("names keep the room", async ({ page }, info) => {
    test.skip(info.project.name !== "laptop");
    const { name, row } = await narrowRows(page);
    const text = row(name).getByRole("button", { name, exact: true });
    expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  });
});

test.describe("196 Spaces folder's explanation", () => {
  test("Admin › Spaces folder explains what it is", async ({ page }, info) => {
    test.skip(!["laptop", "phone"].includes(info.project.name));
    await page.goto("/admin/general");
    await expect(page.getByText("New spaces get their own folders here.")).toBeVisible();
  });
});

test.describe("197 MEATSPACE=1", () => {
  test.skip(({ viewport }) => viewport?.width !== 1440, "one project; sizes are set per test");
  test("an agent session is started with it, with or without a role, and so is a worker", async ({ page }) => {
    test.slow();
    const { id } = await repoSpace(page);
    await page.goto(`/s/${id}`);
    await say(page, "role");
    await expect(page.getByText('"env":{"MEATSPACE":"1"')).toBeVisible();

    const role = `qa197-${Date.now().toString(36)}`;
    expect((await page.request.post("/api/roles", { data: { id: role, name: role, prompt: "QA" } })).ok()).toBe(true);
    const withRole = await repoSpace(page, { role });
    // The fake host is "Chat only", whose agents can't start workers.
    expect((await page.request.put(`/api/space-levels/${withRole.id}`, { data: { level: "full" } })).ok()).toBe(true);
    await page.goto(`/s/${withRole.id}`);
    await say(page, "role");
    const reply = page.getByText(`"agent":"${role}"`);
    await expect(reply).toContainText('"env":{"MEATSPACE":"1"');

    // A worker it starts is briefed with "role", so its reply shows its own setup.
    const worker = unique("Worker");
    await say(
      page,
      `mcp start_worker ${JSON.stringify({ name: worker, brief: "role", folder: { kind: "existing", path: withRole.path } })}`,
    );
    type Node = { id: string; name: string; children?: Node[] };
    const flat = (node: Node): Node[] => [node, ...(node.children ?? []).flatMap(flat)];
    const workerId = async () => {
      const tree = (await (await page.request.get("/api/spaces")).json()) as Node | Node[];
      return [tree]
        .flat()
        .flatMap(flat)
        .find((s) => s.name === worker)?.id;
    };
    await expect.poll(workerId).toBeDefined();
    await page.goto(`/s/${await workerId()}`);
    // The worker gets the app's default role, if another test set one, so only its env is checked.
    await expect(page.getByText('"env":{"MEATSPACE":"1"')).toBeVisible({ timeout: 30_000 });
  });
});
