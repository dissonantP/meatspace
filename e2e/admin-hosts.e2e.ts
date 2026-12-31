import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_HOST, projectsFixture } from "../playwright.config";
import { joinWords } from "../web/src/admin/shellWords";

// Admin › Hosts, Agent CLIs and Spaces folder (tasks 127, 161, 131, 138, 134).
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the hosts and fixture folder of the server playwright.config.ts starts",
);

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const section = (page: Page) => page.locator(".ms-admin-section");
/** The settings on a machine's own page, and the way back to the list. */
const settingsOf = (page: Page) => page.getByRole("region", { name: "Settings" });
const back = (page: Page) => section(page).getByRole("button", { name: "Ephemeral environments", exact: true }).click();

async function openSection(page: Page, name: string) {
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "Admin" }).click();
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("button", { name }).click();
}

/** The fake host's agent command, which starts the scripted agent. */
async function fakeCommand(page: Page): Promise<string[]> {
  const hosts: { name: string; command?: string[] }[] = await (await page.request.get("/api/hosts")).json();
  const command = hosts.find((h) => h.name === FAKE_HOST)?.command;
  if (!command) throw new Error("no fake host");
  return command;
}

test("hosts: add one with a command and a root, check it, edit its roots, delete it; no default host", async ({
  page,
}, info) => {
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  const name = unique("h");
  await openSection(page, "Ephemeral environments");
  await expect(section(page).getByRole("button", { name: "local" })).toBeVisible();
  await expect(section(page).getByRole("img", { name: /default/i })).toHaveCount(0);
  await shot("1-list");

  // A command that fails at once.
  await section(page).getByRole("button", { name: "Add machine" }).click();
  const add = page.getByRole("dialog", { name: "Add machine" });
  await add.getByRole("radio", { name: "Plain SSH" }).check();
  await expect(add.getByRole("button", { name: "Add" })).toBeDisabled();
  await add.getByRole("textbox", { name: "Name" }).fill(name);
  await add.getByRole("textbox", { name: "Command that starts the agent" }).fill("false");
  await add.getByRole("textbox", { name: /^Folders/ }).fill("/srv/work");
  await shot("2-add");
  await add.getByRole("button", { name: "Add" }).click();
  await expect(add).toBeHidden();

  const row = section(page).getByRole("button", { name: new RegExp(`^${name}( |$)`) });
  await row.click();
  const dialog = settingsOf(page);
  await dialog.getByRole("button", { name: "Check" }).click();
  await expect(dialog.getByText("Stopped", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("img", { name: "Stopped" })).toBeVisible();
  await shot("3-error");

  // A command that works (the fake host's, with a quoted script for sh -c): connected.
  await dialog.getByRole("textbox", { name: "Command that starts the agent" }).fill(joinWords(await fakeCommand(page)));
  await expect(dialog.getByRole("status")).toHaveText("Saved");
  await dialog.getByRole("button", { name: "Check" }).click();
  await expect(dialog.getByText("Connected", { exact: true })).toBeVisible();

  // Roots save as you type.
  await dialog.getByRole("textbox", { name: /^Folders/ }).fill("/srv/work\n/srv/other");
  await expect(dialog.getByRole("status")).toHaveText("Saved");
  await shot("4-saved");
  await back(page);
  await row.click();
  await expect(dialog.getByRole("textbox", { name: /^Folders/ })).toHaveValue("/srv/work\n/srv/other");

  await dialog.getByRole("button", { name: "Delete" }).click();
  await page
    .getByRole("dialog", { name: `Delete ${name}?` })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(row).toBeHidden();
});

test("hosts: what a machine's agents can do starts at Replies only and saves as it's picked", async ({
  page,
}, info) => {
  const name = unique("h");
  const settings = { command: ["false"], roots: ["/srv/work"] };
  expect((await page.request.put(`/api/hosts/${name}`, { data: settings })).ok()).toBe(true);
  await openSection(page, "Ephemeral environments");
  const row = section(page).getByRole("button", { name: new RegExp(`^${name}( |$)`) });
  await row.click();
  const dialog = settingsOf(page);
  const levels = dialog.getByRole("group", { name: "What its agents can do" });
  await expect(levels.getByRole("radio", { name: "Replies only" })).toBeChecked();
  await levels.getByRole("radio", { name: "Chat only" }).check();
  await expect(levels.getByText("an attempt, not a firewall")).toBeVisible();
  await expect(dialog.getByRole("status")).toHaveText("Saved");
  await page.screenshot({ path: info.outputPath("levels.png") });
  // Picking the other way of connecting and going back shows what was picked, not what it was when the dialog opened.
  await dialog.getByRole("radio", { name: "Meatspace client" }).check();
  await expect(levels).toBeHidden();
  await dialog.getByRole("radio", { name: "Plain SSH" }).check();
  await expect(levels.getByRole("radio", { name: "Chat only" })).toBeChecked();
  // Full access asks first.
  const full = levels.getByRole("radio", { name: "Full access" });
  const confirm = page.getByRole("dialog", { name: `Give ${name} full access?` });
  await full.click();
  await expect(confirm).toBeVisible();
  await page.screenshot({ path: info.outputPath("full-access.png") });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(levels.getByRole("radio", { name: "Chat only" })).toBeChecked();
  const level = async () =>
    ((await (await page.request.get("/api/hosts")).json()) as { name: string; level?: string }[]).find(
      (h) => h.name === name,
    )?.level;
  expect(await level()).toBe("chat-only");
  await full.click();
  await confirm.getByRole("button", { name: "Give full access" }).click();
  await expect(full).toBeChecked();
  await expect.poll(level).toBe("full");
  await page.reload();
  await openSection(page, "Ephemeral environments");
  await row.click();
  await expect(full).toBeChecked();
  await page.request.delete(`/api/hosts/${name}`);
});

test("hosts: this machine shows its roots", async ({ page }) => {
  await openSection(page, "Ephemeral environments");
  await section(page).getByRole("button", { name: "local" }).click();
  const dialog = settingsOf(page);
  await expect(dialog.getByText(projectsFixture, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("textbox")).toHaveCount(0);
});

test("a new top-level space is on this machine; a child of a space on another host is on that host", async ({
  page,
}) => {
  const top = await (await page.request.post("/api/spaces", { data: { name: unique("Top") } })).json();
  expect(top.settings.host).toBeUndefined();
  const far = await (
    await page.request.post("/api/spaces", { data: { name: unique("Far"), settings: { host: FAKE_HOST } } })
  ).json();
  const child = await (
    await page.request.post("/api/spaces", { data: { name: unique("Child"), parentId: far.id } })
  ).json();
  expect(child.settings.host).toBe(FAKE_HOST);
});

// Each CLI's status and Check again: e2e/admin-hosts-qa.e2e.ts, with scripted CLIs.
test("agent CLIs: the defaults new spaces get", async ({ page }, info) => {
  // The defaults are app-wide, so only one project changes them.
  test.skip(info.project.name !== "laptop", "app-wide defaults");
  await openSection(page, "Accounts & defaults");
  const older = await (await page.request.post("/api/spaces", { data: { name: unique("Older") } })).json();
  await section(page).getByRole("combobox", { name: "Permission mode" }).click();
  await page.getByRole("option", { name: "Plan" }).click();
  await expect(section(page).locator(".ms-save-status")).toHaveText("Saved");
  try {
    const created = await (await page.request.post("/api/spaces", { data: { name: unique("Newer") } })).json();
    expect(created.settings.permissionMode).toBe("plan");
    const kept = await (await page.request.get(`/api/spaces/${older.id}`)).json();
    expect(kept.settings.permissionMode).toBe("auto");
  } finally {
    await section(page).getByRole("combobox", { name: "Permission mode" }).click();
    await page.getByRole("option", { name: "Auto" }).click();
    await expect(section(page).locator(".ms-save-status")).toHaveText("Saved");
  }
});

test("spaces folder: pick a new one; Auto folders made afterwards go there, earlier ones stay", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "laptop", "the spaces folder is app-wide");
  const was: string = (await (await page.request.get("/api/settings/spaces-root")).json()).path;
  const target = join(projectsFixture, unique("spaces"));
  mkdirSync(target, { recursive: true });
  const before = await (await page.request.post("/api/spaces", { data: { name: unique("Before") } })).json();
  await page.request.put(`/api/spaces/${before.id}/docs/notes`, { data: { text: "x" } });
  try {
    await openSection(page, "General");
    await expect(section(page).getByRole("textbox", { name: "Spaces folder" })).toHaveValue(was);
    // The page says what it is.
    await expect(section(page)).toContainText("New spaces get their own folders here");
    await section(page).getByRole("region", { name: "New spaces" }).getByRole("button", { name: "Browse…" }).click();
    const browser = page.getByRole("dialog", { name: "Pick a folder" });
    await browser.getByRole("button", { name: "Expand projects" }).click();
    await browser.getByRole("button", { name: basename(target), exact: true }).click();
    await browser.getByRole("button", { name: `Choose ${basename(target)}` }).click();
    await expect(section(page).getByRole("textbox", { name: "Spaces folder" })).toHaveValue(target);
    await page.screenshot({ path: info.outputPath("spaces-folder.png") });

    const after = await (await page.request.post("/api/spaces", { data: { name: unique("After") } })).json();
    await page.request.put(`/api/spaces/${after.id}/docs/notes`, { data: { text: "x" } });
    const folderOf = async (id: string) =>
      (await (await page.request.get(`/api/spaces/${id}`)).json()).settings.folder.path as string;
    expect(await folderOf(after.id)).toMatch(new RegExp(`^${target}/`));
    expect(await folderOf(before.id)).toMatch(new RegExp(`^${was}/`));
  } finally {
    await page.request.put("/api/settings/spaces-root", { data: { path: was } });
  }
});

test("hosts: the command fills in from the prefix until it's edited, and an edited one is kept", async ({ page }) => {
  const name = unique("p");
  await openSection(page, "Ephemeral environments");
  await section(page).getByRole("button", { name: "Add machine" }).click();
  const add = page.getByRole("dialog", { name: "Add machine" });
  await add.getByRole("radio", { name: "Plain SSH" }).check();
  const command = add.getByRole("textbox", { name: "Command that starts the agent" });
  await add.getByRole("textbox", { name: "Name" }).fill(name);
  await add.getByRole("textbox", { name: "Command to reach it" }).fill("sh -c");
  await expect(command).toHaveValue("sh -c claude-agent-acp");
  await command.fill("sh -c 'exec /opt/acp'");
  await add.getByRole("textbox", { name: "Command to reach it" }).fill("env");
  await expect(command).toHaveValue("sh -c 'exec /opt/acp'");
  await add.getByRole("textbox", { name: /^Folders/ }).fill("/srv/work");
  await add.getByRole("button", { name: "Add" }).click();
  await expect(add).toBeHidden();
  try {
    await section(page)
      .getByRole("button", { name: new RegExp(`^${name}( |$)`) })
      .click();
    const dialog = settingsOf(page);
    await expect(dialog.getByRole("textbox", { name: "Command that starts the agent" })).toHaveValue(
      "sh -c 'exec /opt/acp'",
    );
    await expect(dialog.getByRole("textbox", { name: "Command to reach it" })).toHaveValue("env");
  } finally {
    await page.request.delete(`/api/hosts/${name}`);
  }
});

// Task 475: the sidebar's connector lines shared a class with these text boxes, which then covered the dialog.
test("hosts: each text box of a host's dialog stays inside its field", async ({ page }) => {
  await openSection(page, "Ephemeral environments");
  await section(page).getByRole("button", { name: "Add machine" }).click();
  const add = page.getByRole("dialog", { name: "Add machine" });
  await add.getByRole("radio", { name: "Plain SSH" }).check();
  const boxes = add.getByRole("textbox");
  await expect(boxes).toHaveCount(4);
  for (const box of await boxes.all()) {
    const inside = await box.evaluate((el) => {
      const own = el.getBoundingClientRect();
      const field = el.parentElement?.getBoundingClientRect();
      return !!field && own.top >= field.top && own.bottom <= field.bottom;
    });
    expect(inside).toBe(true);
  }
});

// Task 476. The client is looked for under a home folder that has none, so no machine is touched.
test("hosts: move one from plain SSH to the client and back; nothing changes until Save", async ({ page }, info) => {
  const name = unique("m");
  const nowhere = joinWords(["env", `HOME=${join(projectsFixture, name)}`]);
  const settings = { command: await fakeCommand(page), roots: ["/srv/work"] };
  await page.request.put(`/api/hosts/${name}`, { data: settings });
  const saved = async () => {
    const hosts: { name: string }[] = await (await page.request.get("/api/hosts")).json();
    return hosts.find((h) => h.name === name);
  };
  try {
    await openSection(page, "Ephemeral environments");
    const row = section(page).getByRole("button", { name: new RegExp(`^${name}( |$)`) });
    await row.click();
    const dialog = settingsOf(page);
    const client = dialog.getByRole("radio", { name: "Meatspace client" });
    const ssh = dialog.getByRole("radio", { name: "Plain SSH" });
    const save = dialog.getByRole("button", { name: "Save" });

    await client.check();
    await expect(save).toBeDisabled();
    await dialog.getByRole("textbox", { name: /^Command to reach/ }).fill(nowhere);
    await ssh.check();
    await expect(save).toHaveCount(0);
    await expect(dialog.getByRole("textbox", { name: "Command to reach it" })).toHaveValue("");
    await client.check();
    await dialog.getByRole("textbox", { name: /^Command to reach/ }).fill(nowhere);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await back(page);
    expect(await saved()).toMatchObject(settings);
    expect(await saved()).not.toHaveProperty("client");

    await row.click();
    await client.check();
    await dialog.getByRole("textbox", { name: /^Command to reach/ }).fill(nowhere);
    await page.screenshot({ path: info.outputPath("switching.png") });
    await save.click();
    await expect(dialog.getByRole("textbox", { name: /^Folders/ })).toHaveValue("/srv/work");
    await expect(dialog.getByText(/^Install command\. Run it on local/)).toBeVisible();
    await expect(client).toBeChecked();
    await page.screenshot({ path: info.outputPath("install.png") });
    expect(await saved()).toMatchObject({ client: true });

    // Saved on leaving the field, not while typed, as Meatspace dials what's saved.
    const reach = dialog.getByRole("textbox", { name: /^Command to reach/ });
    const edited = `${nowhere} A=1`;
    await reach.fill(edited);
    await page.waitForTimeout(1200);
    expect(await saved()).toMatchObject({ prefix: ["env", expect.any(String)] });
    await back(page);
    await expect.poll(saved).toMatchObject({ prefix: ["env", expect.any(String), "A=1"] });
    await row.click();
    await expect(dialog.getByText(/A=1.*</).first()).toBeVisible();

    await ssh.check();
    await dialog.getByRole("textbox", { name: /^Folders/ }).fill("/srv/work");
    await save.click();
    await expect(save).toHaveCount(0);
    await expect(ssh).toBeChecked();
    await expect.poll(saved).not.toHaveProperty("client");
  } finally {
    await page.request.delete(`/api/hosts/${name}`);
  }
});

// Task 481, on a made-up answer: only a machine that runs an older client has one to update.
test("hosts: a client's update command says what it is and where to run it", async ({ page }, info) => {
  const name = unique("m");
  const settings = { client: true, prefix: ["false"], roots: ["/srv/work"] };
  expect((await page.request.put(`/api/hosts/${name}`, { data: settings })).ok()).toBe(true);
  const machine = {
    name,
    connected: true,
    updateAvailable: true,
    folders: ["/srv/work"],
    terminals: true,
    loosestMode: "auto",
  };
  await page.route(/\/api\/machines$/, (route) =>
    route.fulfill({ json: { machines: [machine], installer: "/srv/meatspace/install-client.sh" } }),
  );
  try {
    await openSection(page, "Ephemeral environments");
    await section(page)
      .getByRole("button", { name: new RegExp(`^${name}( |$)`) })
      .click();
    const dialog = settingsOf(page);
    await expect(dialog.getByRole("heading", { name: "Update available" })).toBeVisible();
    await dialog.getByText("Update by hand", { exact: true }).click();
    await expect(dialog.getByText("Update command. Run it on local, the machine Meatspace runs on")).toBeVisible();
    await dialog.getByRole("heading", { name: "Update available" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("update.png") });
  } finally {
    await page.request.delete(`/api/hosts/${name}`);
  }
});

// Task 515, on made-up answers: the button itself, and what the dialog says while its update goes and after.
test("hosts: Update runs it from the dialog, which says how it goes", async ({ page }, info) => {
  const name = unique("m");
  const settings = { client: true, prefix: ["false"], roots: ["/srv/work"] };
  expect((await page.request.put(`/api/hosts/${name}`, { data: settings })).ok()).toBe(true);
  const machine = { name, connected: true, folders: ["/srv/work"], terminals: true, loosestMode: "auto" };
  let now: object = { ...machine, updateAvailable: true, working: 2 };
  let started = 0;
  await page.route(/\/api\/machines$/, (route) =>
    route.fulfill({ json: { machines: [now], installer: "/srv/meatspace/install-client.sh" } }),
  );
  await page.route(`**/api/machines/${name}/update`, (route) => {
    started++;
    now = { ...now, update: { state: "running" } };
    return route.fulfill({ status: 202 });
  });
  const shot = (file: string) => page.screenshot({ path: info.outputPath(`${file}.png`) });
  try {
    await openSection(page, "Ephemeral environments");
    await section(page)
      .getByRole("button", { name: new RegExp(`^${name}( |$)`) })
      .click();
    const dialog = settingsOf(page);
    const update = dialog.getByRole("button", { name: "Update", exact: true });
    const command = dialog.getByText("Update command.", { exact: false });
    await expect(dialog.getByText("2 agents are working now.")).toBeVisible();
    await expect(dialog.getByText("--claude-accounts").first()).toBeVisible();
    await expect(command).toBeHidden();
    await update.scrollIntoViewIfNeeded();
    await shot("update-offered");

    await update.click();
    await expect(dialog.getByText("Takes a few minutes, and goes on if you close this.")).toBeVisible();
    await expect(update).toHaveCount(0);
    expect(started).toBe(1);
    await shot("update-running");

    now = {
      ...machine,
      updateAvailable: true,
      update: { state: "failed", said: "me@box: Permission denied (publickey,password)." },
    };
    await expect(dialog.locator(".ms-update-said")).toContainText("Permission denied (publickey,password).");
    await expect(command).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Try again" })).toBeVisible();
    await dialog.getByRole("button", { name: "Try again" }).scrollIntoViewIfNeeded();
    await shot("update-failed");

    now = { ...machine, update: { state: "ran" } };
    await expect(dialog.getByText(`Updated: ${name} is back on the new version.`)).toBeVisible();
    await shot("update-done");
  } finally {
    await page.request.delete(`/api/hosts/${name}`);
  }
});
