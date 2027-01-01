import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST, projectsFixture } from "../playwright.config";
import { joinWords } from "../web/src/admin/shellWords";

// QA's flows for the Admin hosts and agents bundle (tasks 127, 161, 131, 138, 134), with the edge
// cases around them. Hosts are made per test with unique names, so they run at every width; the
// app-wide defaults and spaces folder are changed only by the laptop project. Agent CLI detection
// runs against a server of its own, whose PATH has a scripted `claude` and `codex`.
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the hosts and fixture folder of the server playwright.config.ts starts",
);

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const section = (page: Page) => page.locator(".ms-admin-section");
/** The settings on a machine's own page, and the way back to the list. */
const settingsOf = (page: Page) => page.getByRole("region", { name: "Settings" });
const back = (page: Page) => section(page).getByRole("button", { name: "Ephemeral environments", exact: true }).click();
const appWide = (info: { project: { name: string } }) => info.project.name === "laptop";
const form = (page: Page) => page.getByRole("dialog", { name: "New space" });

type HostInfo = { name: string; roots: string[]; command?: string[]; connected: boolean; error?: string };
const hosts = async (page: Page): Promise<HostInfo[]> => (await page.request.get("/api/hosts")).json();
const hostNamed = async (page: Page, name: string) => (await hosts(page)).find((h) => h.name === name);

async function openSection(page: Page, name: string, base = "") {
  await page.goto(`${base}/`);
  await page.getByRole("banner").getByRole("button", { name: "Admin" }).click();
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("button", { name }).click();
}

const hostRow = (page: Page, name: string) => section(page).getByRole("button", { name: new RegExp(`^${name}( |$)`) });

/** Adds a host through Add host. */
async function addHost(page: Page, name: string, command: string, roots: string) {
  await section(page).getByRole("button", { name: "Add machine" }).click();
  const add = page.getByRole("dialog", { name: "Add machine" });
  await add.getByRole("radio", { name: "Plain SSH" }).check();
  await add.getByRole("textbox", { name: "Name" }).fill(name);
  await add.getByRole("textbox", { name: "Command that starts the agent" }).fill(command);
  await add.getByRole("textbox", { name: /^Folders/ }).fill(roots);
  return add;
}

async function fakeCommand(page: Page) {
  const command = (await hostNamed(page, FAKE_HOST))?.command;
  if (!command) throw new Error("no fake host");
  return joinWords(command);
}

async function choose(page: Page, scope: ReturnType<Page["locator"]>, label: string, option: RegExp | string) {
  await scope.getByRole("combobox", { name: label }).click();
  // A picker of a tree (of spaces) is made of tree items, not options.
  await page
    .getByRole("option", { name: option })
    .or(page.getByRole("treeitem", { name: option }))
    .click();
}

type Tree = { id: string; name: string; settings: Record<string, unknown>; children: Tree[] };
const all = (t: Tree): Tree[] => [t, ...t.children.flatMap(all)];
const spacePathd = async (page: Page, name: string) =>
  all(await (await page.request.get("/api/spaces")).json()).find((s) => s.name === name);

/** Makes a space through the top bar's New space form, optionally under `parent`. */
async function newSpaceFromForm(page: Page, name: string, parent?: string) {
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
  await expect(form(page)).toBeVisible();
  if (parent) await choose(page, form(page), "Parent", new RegExp(parent));
  await form(page).getByRole("textbox", { name: "Name" }).fill(name);
}

test.describe("127 Admin › Hosts", () => {
  test("add a host with a command and a root: error, then connected; edit its roots; they survive a reload", async ({
    page,
  }, info) => {
    // A long flow, over several connections to the host.
    test.slow();
    const shot = (n: string) => page.screenshot({ path: info.outputPath(`${n}.png`), fullPage: true });
    const name = unique("qa");
    await openSection(page, "Ephemeral environments");
    const add = await addHost(page, name, "false", "/srv/work");
    await add.getByRole("button", { name: "Add" }).click();
    await expect(add).toBeHidden();
    await expect(hostRow(page, name)).toBeVisible();
    // Not started yet: neither connected nor an error.
    await expect((await hostNamed(page, name))?.connected).toBe(false);

    await hostRow(page, name).click();
    const dialog = settingsOf(page);
    await expect(dialog.getByRole("textbox", { name: "Command that starts the agent" })).toHaveValue("false");
    await dialog.getByRole("button", { name: "Check" }).click();
    await expect(dialog.getByRole("img", { name: "Stopped" })).toBeVisible();
    await shot("1-error");
    await back(page);
    // The list says so too, not as an error.
    await expect(hostRow(page, name)).toContainText("The command that starts its agent ended");
    await expect(hostRow(page, name).locator(".ms-row-error")).toHaveCount(0);

    // A command that works: connected, in the dialog and the list.
    await hostRow(page, name).click();
    await dialog.getByRole("textbox", { name: "Command that starts the agent" }).fill(await fakeCommand(page));
    await expect(dialog.getByRole("status")).toHaveText("Saved");
    await dialog.getByRole("button", { name: "Check" }).click();
    await expect(dialog.getByText("Connected", { exact: true })).toBeVisible();
    // No default marker or setting anywhere (task 161).
    await expect(dialog.getByRole("img", { name: /default/i })).toHaveCount(0);
    await expect(dialog.getByRole("checkbox")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: /default/i })).toHaveCount(0);

    await dialog.getByRole("textbox", { name: /^Folders/ }).fill("/srv/work\n/srv/other");
    await expect(dialog.getByRole("status")).toHaveText("Saved");
    await shot("2-connected");
    await back(page);
    await expect(hostRow(page, name).locator(".ms-row-error")).toHaveCount(0);

    await page.reload();
    await hostRow(page, name).click();
    await expect(dialog.getByRole("textbox", { name: /^Folders/ })).toHaveValue("/srv/work\n/srv/other");
    expect((await hostNamed(page, name))?.roots).toEqual(["/srv/work", "/srv/other"]);

    // A root that isn't absolute isn't saved.
    await dialog.getByRole("textbox", { name: /^Folders/ }).fill("relative");
    await expect(dialog.getByRole("status")).toHaveText("Not saved");
    await back(page);
    expect((await hostNamed(page, name))?.roots).toEqual(["/srv/work", "/srv/other"]);
    await page.request.delete(`/api/hosts/${name}`);
  });

  test("Add host refuses a bad name, a missing command or root, an open quote, and local", async ({ page }) => {
    await openSection(page, "Ephemeral environments");
    const add = await addHost(page, "Bad_Name", "x", "/srv");
    const addButton = add.getByRole("button", { name: "Add" });
    await expect(addButton).toBeDisabled();
    await add.getByRole("textbox", { name: "Name" }).fill(unique("qa"));
    await expect(addButton).toBeEnabled();
    await add.getByRole("textbox", { name: /^Folders/ }).fill("");
    await expect(addButton).toBeDisabled();
    await add.getByRole("textbox", { name: /^Folders/ }).fill("relative/path");
    await expect(addButton).toBeDisabled();
    await add.getByRole("textbox", { name: /^Folders/ }).fill("/srv");
    await add.getByRole("textbox", { name: "Command that starts the agent" }).fill("sh -c 'open");
    await expect(add.getByRole("textbox", { name: "Command that starts the agent" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(addButton).toBeDisabled();
    await add.getByRole("textbox", { name: "Command that starts the agent" }).fill("");
    await expect(addButton).toBeDisabled();

    await add.getByRole("textbox", { name: "Command that starts the agent" }).fill("x");
    await add.getByRole("textbox", { name: "Name" }).fill("local");
    await addButton.click();
    await expect(add.getByText("local is this machine")).toBeVisible();
    await expect(add).toBeVisible();
  });

  test("Add host with the name of a host that exists doesn't replace that host", async ({ page }) => {
    const name = unique("qa");
    await page.request.put(`/api/hosts/${name}`, { data: { command: ["keep-me"], roots: ["/srv/keep"] } });
    await openSection(page, "Ephemeral environments");
    const add = await addHost(page, name, "replaced", "/srv/replaced");
    await add.getByRole("button", { name: "Add" }).click();
    // Either refused in the dialog or never sent; the host that was there is unchanged.
    const kept = await hostNamed(page, name);
    expect(kept?.command).toEqual(["keep-me"]);
    expect(kept?.roots).toEqual(["/srv/keep"]);
    await page.request.delete(`/api/hosts/${name}`);
  });

  test("Check ends in connected or an error for a command that starts but never answers", async ({ page }) => {
    // The bound is QA's, not the spec's: a Check must end, so the host shows connected or an error.
    test.setTimeout(120_000);
    const name = unique("qa");
    // Like a command that left out the adapter: a process that runs but never speaks ACP. It exits
    // on its own after 70s so the test server can still stop.
    await page.request.put(`/api/hosts/${name}`, { data: { command: ["sleep", "70"], roots: ["/srv"] } });
    await openSection(page, "Ephemeral environments");
    await hostRow(page, name).click();
    const dialog = settingsOf(page);
    await dialog.getByRole("button", { name: "Check" }).click();
    await expect(dialog.getByRole("button", { name: "Check" })).toBeEnabled({ timeout: 60_000 });
    await expect(dialog.getByRole("img", { name: /^(Connected|Not connected|Stopped)$/ })).toBeVisible();
    await page.request.delete(`/api/hosts/${name}`);
  });

  test("this machine lists its roots, readable in full, and has nothing to edit", async ({ page }, info) => {
    await openSection(page, "Ephemeral environments");
    await hostRow(page, "local").click();
    const dialog = settingsOf(page);
    const spacesRoot: string = (await (await page.request.get("/api/settings/spaces-root")).json()).path;
    for (const root of [projectsFixture, spacesRoot]) {
      const text = dialog.getByText(root, { exact: true });
      await expect(text).toBeVisible();
      // The whole path shows, not cut off with an ellipsis (a phone can't hover for the tooltip).
      expect(await text.evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
    }
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Delete" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Check" }).click();
    // This machine's Check starts the real adapter and finds its agent CLIs, which can be slow.
    await expect(dialog.getByText("Connected", { exact: true })).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: info.outputPath("local.png") });
  });

  test("a host added in Admin is offered in the new-space form at once; delete is refused while a space is on it", async ({
    page,
  }) => {
    const name = unique("qa");
    await openSection(page, "Ephemeral environments");
    const add = await addHost(page, name, await fakeCommand(page), tmpdir());
    await add.getByRole("button", { name: "Add" }).click();
    await expect(add).toBeHidden();

    await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
    await form(page).getByRole("combobox", { name: "Machine" }).click();
    await expect(page.getByRole("option", { name, exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");

    const space = await (
      await page.request.post("/api/spaces", {
        data: { name: unique("On"), settings: { host: name, folder: { kind: "existing", path: FAKE_FOLDER } } },
      })
    ).json();
    await openSection(page, "Ephemeral environments");
    await hostRow(page, name).click();
    await settingsOf(page).getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: `Delete ${name}?` })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect.poll(async () => !!(await hostNamed(page, name))).toBe(true);

    await page.request.delete(`/api/spaces/${space.id}`);
    await page.reload();
    await settingsOf(page).getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: `Delete ${name}?` })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(hostRow(page, name)).toBeHidden();
    expect(await hostNamed(page, name)).toBeUndefined();
  });
});

test.describe("161 No default host", () => {
  test("Hosts has no default marker; the defaults have no host", async ({ page }, info) => {
    await openSection(page, "Ephemeral environments");
    await expect(hostRow(page, "local")).toBeVisible();
    await expect(section(page).getByRole("img", { name: /default/i })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("hosts.png"), fullPage: true });
    const defaults = await (await page.request.get("/api/settings/space-defaults")).json();
    expect(defaults).not.toHaveProperty("host");
  });

  test("a new top-level space gets this machine; a child of a remote space gets that host", async ({ page }, info) => {
    const top = unique("Top");
    await newSpaceFromForm(page, top);
    await expect(form(page).getByRole("combobox", { name: "Machine" })).toHaveText("local");
    await form(page).getByRole("button", { name: "Create" }).click();
    await expect(form(page)).toBeHidden();
    expect((await spacePathd(page, top))?.settings.host ?? "local").toBe("local");

    const far = unique("Far");
    await page.request.post("/api/spaces", {
      data: { name: far, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } } },
    });
    const child = unique("Child");
    await newSpaceFromForm(page, child, far);
    await expect(form(page).getByRole("combobox", { name: "Machine" })).toHaveText(FAKE_HOST);
    await page.screenshot({ path: info.outputPath("child-form.png") });
    await form(page).getByRole("button", { name: "Create" }).click();
    await expect(form(page)).toBeHidden();
    expect((await spacePathd(page, child))?.settings.host).toBe(FAKE_HOST);
  });
});

test.describe("131 Agent CLIs", () => {
  // A server of its own per project, so its PATH decides which agent CLIs it finds.
  let server: ChildProcess | undefined;
  let base = "";
  let bin = "";
  const script = (name: string, body: string) => {
    writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, name), 0o755);
  };
  const claudeReady = () =>
    script("claude", `case "$1" in --version) echo "2.1.0 (Claude Code)";; auth) echo '{"loggedIn":true}';; esac`);
  const codex = (loggedIn: boolean) =>
    script("codex", `case "$1" in --version) echo "codex-cli 0.9.0";; login) exit ${loggedIn ? 0 : 1};; esac`);

  test.beforeAll(async () => {
    const port = Number(process.env.MEATSPACE_E2E_PORT ?? 8197) + 50 + test.info().workerIndex;
    const dir = join(tmpdir(), `meatspace-e2e-clis-${port}`);
    rmSync(dir, { recursive: true, force: true });
    bin = join(dir, "bin");
    mkdirSync(bin, { recursive: true });
    const root = join(import.meta.dirname, "..");
    const env = {
      ...process.env,
      // No real Codex login is read: the server looks for one under HOME.
      HOME: dir,
      CODEX_HOME: "",
      PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`,
      MEATSPACE_CONFIG: join(dir, "config"),
      MEATSPACE_CLAUDE_DIR: join(dir, "claude"),
      MEATSPACE_ADDR: `127.0.0.1:${port}`,
      MEATSPACE_PROJECTS: projectsFixture,
    };
    mkdirSync(env.MEATSPACE_CONFIG, { recursive: true });
    execFileSync(join(root, "node_modules/.bin/tsx"), ["server/src/auth/set-password.ts"], {
      cwd: root,
      env,
      input: "clis password\n",
    });
    server = spawn(process.execPath, ["server/dist/main.js"], { cwd: root, env, stdio: "ignore" });
    base = `http://127.0.0.1:${port}`;
    await expect
      .poll(async () => (await fetch(`${base}/api/health`).catch(() => undefined))?.status, { timeout: 15_000 })
      .toBeDefined();
  });

  test.afterAll(() => {
    server?.kill();
  });

  test("Claude ready and Codex absent: both statuses, Claude the default; Check again picks up a change", async ({
    page,
  }, info) => {
    claudeReady();
    rmSync(join(bin, "codex"), { force: true });
    expect((await page.request.post(`${base}/api/login`, { data: { password: "clis password" } })).ok()).toBe(true);
    await openSection(page, "Accounts & defaults", base);
    const claude = section(page).locator(".ms-row", { hasText: "Claude Code" }).first();
    const codexRow = section(page).locator(".ms-row", { hasText: "Codex" }).first();
    await expect(claude).toContainText("2.1.0");
    await expect(claude.getByRole("img", { name: "Ready" })).toBeVisible();
    await expect(claude.getByRole("img", { name: "Default for new spaces" })).toBeVisible();
    await expect(codexRow).toContainText("Not found");
    await expect(codexRow.getByRole("img", { name: "Not found" })).toBeVisible();
    await expect(section(page).getByRole("img", { name: "Default for new spaces" })).toHaveCount(1);
    // Only a CLI Meatspace can run and that's ready can be the default.
    await section(page).getByRole("combobox", { name: "Agent CLI" }).click();
    await expect(page.getByRole("option")).toHaveText(["Claude Code"]);
    await page.keyboard.press("Escape");
    await page.screenshot({ path: info.outputPath("1-absent.png"), fullPage: true });

    // Codex installed but not logged in.
    codex(false);
    await section(page).getByRole("button", { name: "Check again" }).click();
    await expect(codexRow).toContainText("Codex Not logged in");
    await expect(codexRow).toContainText("Needs setup");
    await page.screenshot({ path: info.outputPath("2-not-logged-in.png"), fullPage: true });

    // Logged in: ready, and a choice.
    codex(true);
    await section(page).getByRole("button", { name: "Check again" }).click();
    await expect(codexRow).toContainText("Ready");
    await section(page).getByRole("combobox", { name: "Agent CLI" }).click();
    await expect(page.getByRole("option")).toHaveText(["Claude Code", "Codex"]);
    await page.keyboard.press("Escape");

    // Claude logged out.
    script(
      "claude",
      `case "$1" in --version) echo "2.1.0 (Claude Code)";; auth) echo '{"loggedIn":false}'; exit 1;; esac`,
    );
    await section(page).getByRole("button", { name: "Check again" }).click();
    await expect(claude).toContainText("Not logged in");
    await expect(claude.getByRole("img", { name: "Needs setup" })).toBeVisible();

    // Removed again, and the page reloaded: found afresh.
    rmSync(join(bin, "codex"));
    claudeReady();
    await page.reload();
    await expect(codexRow).toContainText("Not found");
    await expect(claude.getByRole("img", { name: "Ready" })).toBeVisible();
  });
});

test.describe("138 Admin defaults for permission mode and model", () => {
  test("change both; a new space gets them and its agent starts with them; an older space keeps its own", async ({
    page,
  }, info) => {
    await openSection(page, "Accounts & defaults");
    const panel = section(page);
    await expect(panel.getByRole("combobox", { name: "Permission mode" })).toBeVisible();
    await expect(panel.getByRole("combobox", { name: "Model" })).toBeVisible();
    await panel.getByRole("combobox", { name: "Model" }).click();
    await page.screenshot({ path: info.outputPath("model-open.png"), fullPage: true });
    await page.keyboard.press("Escape");
    test.skip(!appWide(info), "the defaults are app-wide");

    const was = await (await page.request.get("/api/settings/space-defaults")).json();
    const older = unique("Older");
    await page.request.post("/api/spaces", { data: { name: older } });
    try {
      await choose(page, panel, "Permission mode", "Plan");
      await expect(panel.locator(".ms-save-status")).toHaveText("Saved");
      await choose(page, panel, "Model", /^Opus/);
      await expect(panel.locator(".ms-save-status")).toHaveText("Saved");
      await page.reload();
      await expect(panel.getByRole("combobox", { name: "Permission mode" })).toHaveText("Plan");
      await expect(panel.getByRole("combobox", { name: "Model" })).toHaveText(/^Opus/);

      const name = unique("Newer");
      await newSpaceFromForm(page, name);
      await form(page).getByRole("button", { name: "Create" }).click();
      await expect(form(page)).toBeHidden();
      const created = await spacePathd(page, name);
      expect(created?.settings.permissionMode).toBe("plan");
      expect(created?.settings.model).toBe("opus");
      const kept = await spacePathd(page, older);
      expect(kept?.settings.permissionMode).toBe(was.permissionMode);
      expect(kept?.settings.model).toBe(was.model);

      // Its agent starts with them: a new space on the fake host, so an agent can start.
      const onFake = await (
        await page.request.post("/api/spaces", {
          data: {
            name: unique("Agent"),
            settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
          },
        })
      ).json();
      const prompt = await page.request.post(`/api/spaces/${onFake.id}/agent/prompt`, { data: { text: "hello" } });
      expect(prompt.ok()).toBe(true);
      const agent = await (await page.request.get(`/api/spaces/${onFake.id}/agent`)).json();
      expect(agent.modes?.currentModeId).toBe("plan");
      expect(agent.model?.current).toBe("opus");
    } finally {
      // Only this test's fields, over the defaults as they are now: another test may be changing the rest.
      const { model: _, ...now } = await (await page.request.get("/api/settings/space-defaults")).json();
      const { agentCli, permissionMode, model } = was;
      await page.request.put("/api/settings/space-defaults", {
        data: { ...now, agentCli, permissionMode, ...(model && { model }) },
      });
    }
  });

  test("a change here keeps what Admin › Reporting saved meanwhile", async ({ page }, info) => {
    test.skip(!appWide(info), "the defaults are app-wide");
    await openSection(page, "Accounts & defaults");
    const panel = section(page);
    await expect(panel.getByRole("combobox", { name: "Permission mode" })).toBeVisible();
    const was = await (await page.request.get("/api/settings/space-defaults")).json();
    const hear = { mode: "after-turns", turns: 4 };
    try {
      // Reporting's part changes after this page loaded the defaults.
      await page.request.put("/api/settings/space-defaults", { data: { ...was, hearAboutSubspaces: hear } });
      await choose(page, panel, "Permission mode", "Plan");
      await expect(panel.locator(".ms-save-status")).toHaveText("Saved");
      const saved = await (await page.request.get("/api/settings/space-defaults")).json();
      expect(saved).toMatchObject({ permissionMode: "plan", hearAboutSubspaces: hear });
    } finally {
      const now = await (await page.request.get("/api/settings/space-defaults")).json();
      await page.request.put("/api/settings/space-defaults", {
        data: { ...now, permissionMode: was.permissionMode, hearAboutSubspaces: was.hearAboutSubspaces },
      });
    }
  });
});

test.describe("134 Admin › Spaces folder", () => {
  test("change it with the folder browser; Auto folders made afterwards go there, earlier ones stay", async ({
    page,
  }, info) => {
    await openSection(page, "General");
    const was: string = (await (await page.request.get("/api/settings/spaces-root")).json()).path;
    const field = section(page).getByRole("textbox", { name: "Spaces folder" });
    await expect(field).toHaveValue(was);
    await section(page).getByRole("region", { name: "New spaces" }).getByRole("button", { name: "Browse…" }).click();
    const browser = page.getByRole("dialog", { name: "Pick a folder" });
    await expect(browser).toBeVisible();
    await page.screenshot({ path: info.outputPath("browser.png") });
    if (!appWide(info)) {
      await browser.getByRole("button", { name: "Cancel" }).click();
      await expect(field).toHaveValue(was);
      test.skip(true, "the spaces folder is app-wide");
    }
    await browser.getByRole("button", { name: "Cancel" }).click();

    const target = join(projectsFixture, unique("spaces"));
    mkdirSync(target, { recursive: true });
    const before = await (await page.request.post("/api/spaces", { data: { name: unique("Before") } })).json();
    await page.request.put(`/api/spaces/${before.id}/docs/notes`, { data: { text: "x" } });
    const folderOf = async (id: string) =>
      (await (await page.request.get(`/api/spaces/${id}`)).json()).settings.folder?.path as string | undefined;
    const beforeFolder = await folderOf(before.id);
    expect(beforeFolder).toMatch(new RegExp(`^${was}/`));
    try {
      await section(page).getByRole("region", { name: "New spaces" }).getByRole("button", { name: "Browse…" }).click();
      await browser.getByRole("button", { name: `Expand ${basename(projectsFixture)}` }).click();
      await browser.getByRole("button", { name: basename(target), exact: true }).click();
      await browser.getByRole("button", { name: `Choose ${basename(target)}` }).click();
      await expect(field).toHaveValue(target);
      await page.reload();
      await expect(field).toHaveValue(target);

      // An Auto space made in the form, then a doc added: its folder is made in the new root.
      const name = unique("After");
      await newSpaceFromForm(page, name);
      await expect(form(page).getByRole("radio", { name: "Auto" })).toBeChecked();
      await form(page).getByRole("button", { name: "Create" }).click();
      await expect(form(page)).toBeHidden();
      const after = await spacePathd(page, name);
      await page.request.put(`/api/spaces/${after?.id}/docs/notes`, { data: { text: "y" } });
      expect(await folderOf(after?.id ?? "")).toMatch(new RegExp(`^${target}/`));
      expect(await folderOf(before.id)).toBe(beforeFolder);
      // The earlier space's folder is still one agents may work in.
      const local = await hostNamed(page, "local");
      expect(local?.roots).toEqual(expect.arrayContaining([target, was]));
    } finally {
      await page.request.put("/api/settings/spaces-root", { data: { path: was } });
    }
  });
});
