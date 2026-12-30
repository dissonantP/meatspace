import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FAKE_HOST, projectsFixture } from "../playwright.config";

// QA's flows for the space settings bundle (tasks 114, 115, 116, 132), with the edges around them.
// Agents run on the fake host (server/src/agents/testing/fake-agent.ts); a space moves to a second
// host added per test, which runs the same scripted agent.
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the hosts and fixture folder of the server playwright.config.ts starts",
);
// Several agent starts and dialogs per test.
test.describe.configure({ timeout: 90_000 });

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const view = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const replies = (page: Page) => chat(page).locator(".ms-chat-agent");
const briefings = (page: Page) => chat(page).locator(".ms-inbox-row", { hasText: "Briefing" });
const saved = (dialog: Locator) => expect(dialog.getByRole("status")).toHaveText("Saved");

type SpaceJson = { id: string; name: string; state: string; settings: Record<string, unknown> };
type AgentJson = {
  id: string;
  host: string;
  cwd: string;
  modes?: { currentModeId: string };
  model?: { current: string };
};

async function makeSpace(page: Page, name: string, settings: Record<string, unknown> = {}, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, settings, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
const spaceOf = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/spaces/${id}`)).json()) as SpaceJson;
const agentOf = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/spaces/${id}/agent`)).json()) as AgentJson | null;
const prompt = async (page: Page, id: string, text: string) =>
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
const settled = (page: Page, id: string) => expect.poll(async () => (await spaceOf(page, id)).state).toBe("idle");

/** A fresh folder under the local fixture root, which the fake host's browser reaches through its tmp root. */
function fixtureFolder(label: string) {
  const path = join(projectsFixture, unique(label).replace(/\s/g, "-"));
  mkdirSync(path, { recursive: true });
  return path;
}

async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

async function openSettings(page: Page, name: string) {
  await view(page, name).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(name);
  return dialog;
}

async function pick(dialog: Locator, label: string, option: string) {
  await dialog.getByRole("combobox", { name: label }).click();
  await dialog.page().getByRole("option", { name: option, exact: true }).click();
}

/** The options a select offers, with "(disabled)" after one that can't be picked. */
async function optionsOf(dialog: Locator, label: string) {
  await dialog.getByRole("combobox", { name: label }).click();
  const page = dialog.page();
  const list = await page
    .getByRole("option")
    .evaluateAll((els) =>
      els.map((e) => `${e.textContent}${e.getAttribute("aria-disabled") === "true" ? " (disabled)" : ""}`),
    );
  await page.keyboard.press("Escape");
  return list;
}

/** Types a folder's path in the settings dialog (the folder browser has its own tests). */
async function typeFolder(dialog: Locator, path: string) {
  const field = dialog.getByRole("textbox", { name: "Folder" });
  await field.fill(path);
  await field.press("Enter");
}

async function newConversation(page: Page, name: string) {
  await view(page, name).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "New conversation" }).click();
  await page
    .getByRole("dialog", { name: "Start a new conversation?" })
    .getByRole("button", { name: "New conversation" })
    .click();
  // It starts a fresh agent first, which on a host not up yet starts that host's process too.
  await expect(page.getByRole("dialog", { name: "Start a new conversation?" })).toBeHidden({ timeout: 20_000 });
}

async function say(page: Page, text: string, reply: string | RegExp) {
  await box(page).fill(text);
  await box(page).press("Control+Enter");
  await expect(replies(page).last()).toHaveText(reply);
}

test.describe("114 Space settings dialog", () => {
  test("opens from the title's icon, the title's ⋯ and a row's ⋯; each dropdown lists the real options, preselected", async ({
    page,
  }, info) => {
    const role = unique("qa-role").replace(/\s/g, "-");
    expect((await page.request.post("/api/roles", { data: { id: role, name: role, prompt: "" } })).ok()).toBe(true);
    const name = unique("Open");
    const id = await makeSpace(page, name, {
      host: FAKE_HOST,
      role,
      permissionMode: "plan",
      model: "sonnet",
      hearAboutSubspaces: { mode: "after-turns", turns: 3 },
    });
    const hostNames = async () =>
      ((await (await page.request.get("/api/hosts")).json()) as { name: string }[]).map((h) => h.name);
    // Other tests add hosts and delete them meanwhile: the dialog's are among those there before it opened or after.
    const hostsBefore = await hostNames();
    await page.goto(`/s/${id}`);
    const dialog = await openSettings(page, name);
    await page.screenshot({ path: info.outputPath("dialog.png") });

    await expect(dialog.getByRole("combobox", { name: "Role" })).toHaveText(role);
    await expect(dialog.getByRole("combobox", { name: "Machine" })).toHaveText(FAKE_HOST);
    await expect(dialog.getByRole("combobox", { name: "Permission mode" })).toHaveText("Plan");
    await expect(dialog.getByRole("combobox", { name: "Model" })).toHaveText("Sonnet");
    await expect(dialog.getByRole("combobox", { name: "Hear about subspaces" })).toHaveText("Once enough has changed");
    await expect(dialog.getByRole("spinbutton", { name: "Turns" })).toHaveValue("3");
    await expect(dialog.getByRole("textbox", { name: "Folder" })).toBeEditable();

    // The hosts and roles are the server's own (other tests add theirs meanwhile); no "Default (…)" entries anywhere.
    const hostOptions = await optionsOf(dialog, "Machine");
    const roleOptions = await optionsOf(dialog, "Role");
    const hosts = [...hostsBefore, ...(await hostNames())];
    const roles = ((await (await page.request.get("/api/roles")).json()) as { name?: string; error?: string }[])
      .filter((r) => !r.error)
      .map((r) => r.name);
    expect(hostOptions).toEqual(expect.arrayContaining(["local", FAKE_HOST]));
    expect(hosts).toEqual(expect.arrayContaining(hostOptions));
    expect(roleOptions[0]).toBe("None");
    expect(roleOptions).toContain(role);
    expect(roles).toEqual(expect.arrayContaining(roleOptions.slice(1)));
    for (const label of ["Agent", "Role", "Machine", "Permission mode", "Model", "Hear about subspaces"])
      expect((await optionsOf(dialog, label)).some((o) => o.startsWith("Default ("))).toBe(false);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();

    await view(page, name).getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await expect(page.getByRole("dialog", { name })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog", { name })).toBeHidden();

    await showNavigator(page);
    const row = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
    await row.hover();
    await row.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).click();
    await expect(page.getByRole("dialog", { name })).toBeVisible();
  });

  test("rename: the navigator and a child's breadcrumb update, and it survives a reload; an empty name isn't saved", async ({
    page,
  }, info) => {
    const name = unique("Rename");
    const id = await makeSpace(page, name);
    const childId = await makeSpace(page, unique("Kid"), {}, id);
    await page.goto(`/s/${id}`);
    const dialog = await openSettings(page, name);

    await dialog.getByRole("textbox", { name: "Name" }).fill("");
    await expect(dialog.getByRole("status")).toHaveText("Not saved");
    await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveAttribute("aria-invalid", "true");
    await page.screenshot({ path: info.outputPath("empty-name.png") });
    expect((await spaceOf(page, id)).name).toBe(name);

    const renamed = unique("Renamed");
    await dialog.getByRole("textbox", { name: "Name" }).fill(`  ${renamed}  `);
    const after = page.getByRole("dialog", { name: renamed });
    await saved(after);
    expect((await spaceOf(page, id)).name).toBe(renamed);
    await after.getByRole("button", { name: "Close" }).click();
    await expect(view(page, renamed).getByRole("heading", { name: renamed })).toBeVisible();
    await showNavigator(page);
    await expect(navigator(page).getByRole("button", { name: renamed, exact: true })).toBeVisible();

    await page.reload();
    await expect(view(page, renamed)).toBeVisible();
    await page.goto(`/s/${childId}`);
    if (info.project.name !== "phone")
      await expect(page.getByRole("navigation", { name: "Parent spaces", exact: true })).toContainText(renamed);
  });

  test("role and a browsed folder are saved and preselected after a reload", async ({ page }) => {
    const role = unique("qa-role").replace(/\s/g, "-");
    await page.request.post("/api/roles", { data: { id: role, name: role, prompt: "" } });
    const folder = fixtureFolder("picked");
    const name = unique("Role");
    const id = await makeSpace(page, name);
    await page.goto(`/s/${id}`);
    let dialog = await openSettings(page, name);
    await expect(dialog.getByRole("textbox", { name: "Folder" })).toHaveValue("");
    await pick(dialog, "Role", role);
    await saved(dialog);
    await dialog.getByRole("button", { name: "Browse…" }).click();
    const browser = page.getByRole("dialog", { name: "Pick a folder" });
    await browser.getByRole("button", { name: "Expand projects" }).click();
    const base = folder.split("/").at(-1) as string;
    await browser.getByRole("button", { name: base, exact: true }).click();
    await browser.getByRole("button", { name: `Choose ${base}` }).click();
    await saved(dialog);
    expect((await spaceOf(page, id)).settings).toMatchObject({ role, folder: { kind: "existing", path: folder } });

    // Back to no role.
    await pick(dialog, "Role", "None");
    await saved(dialog);
    expect((await spaceOf(page, id)).settings.role).toBeUndefined();
    await pick(dialog, "Role", role);
    await saved(dialog);

    await page.reload();
    dialog = await openSettings(page, name);
    await expect(dialog.getByRole("combobox", { name: "Role" })).toHaveText(role);
    await expect(dialog.getByRole("textbox", { name: "Folder" })).toHaveValue(folder);
  });

  test("a new host or folder for a space with a running agent applies when its agent next starts", async ({ page }) => {
    const first = fixtureFolder("first");
    const second = fixtureFolder("second");
    const name = unique("Move");
    const id = await makeSpace(page, name, { host: FAKE_HOST, folder: { kind: "existing", path: first } });
    await page.goto(`/s/${id}`);
    await say(page, "hello", "echo: hello");
    const running = (await agentOf(page, id)) as AgentJson;
    expect([running.host, running.cwd]).toEqual([FAKE_HOST, first]);

    let dialog = await openSettings(page, name);
    await typeFolder(dialog, second);
    await expect(dialog.getByRole("textbox", { name: "Folder" })).toHaveValue(second);
    await saved(dialog);
    // The running agent stays where it is.
    expect(await agentOf(page, id)).toMatchObject({ id: running.id, cwd: first });
    await dialog.getByRole("button", { name: "Close" }).click();
    await newConversation(page, name);
    await expect.poll(async () => (await agentOf(page, id))?.cwd).toBe(second);
    await say(page, "after the folder", "echo: after the folder");

    // Another host like the fake one: the same scripted agent, its own process.
    const fake = ((await (await page.request.get("/api/hosts")).json()) as { name: string; command: string[] }[]).find(
      (h) => h.name === FAKE_HOST,
    );
    const other = unique("second").replace(/\s/g, "-");
    const added = await page.request.put(`/api/hosts/${other}`, {
      data: { command: fake?.command, prefix: ["env"], roots: [tmpdir()] },
    });
    expect(added.ok()).toBe(true);
    dialog = await openSettings(page, name);
    await pick(dialog, "Machine", other);
    // Its files and chat could be left behind, so it asks first.
    await page.getByRole("button", { name: "Start empty there" }).click();
    // A folder is on one host: the new host starts from Auto.
    await expect(dialog.getByRole("textbox", { name: "Folder" })).toHaveValue("");
    await saved(dialog);
    expect((await spaceOf(page, id)).settings).toMatchObject({ host: other, folder: { kind: "auto" } });
    // Auto folders are made on this machine only, so a folder on the new host is picked in its browser.
    const third = fixtureFolder("third");
    await typeFolder(dialog, third);
    await saved(dialog);
    expect((await spaceOf(page, id)).settings).toMatchObject({
      host: other,
      folder: { kind: "existing", path: third },
    });
    expect(await agentOf(page, id)).toMatchObject({ host: FAKE_HOST, cwd: second });
    await dialog.getByRole("button", { name: "Close" }).click();
    await newConversation(page, name);
    await expect.poll(async () => (await agentOf(page, id))?.host).toBe(other);
    expect((await agentOf(page, id))?.cwd).toBe(third);
    await say(page, "on the new host", "echo: on the new host");

    await page.reload();
    dialog = await openSettings(page, name);
    await expect(dialog.getByRole("combobox", { name: "Machine" })).toHaveText(other);
    await page.request.delete(`/api/spaces/${id}`);
    await page.request.delete(`/api/hosts/${other}`);
  });
});

test.describe("115 Hear about subspaces", () => {
  test("Once enough has changed after 2 turns holds a briefing for your next message; Never attaches nothing; the info card", async ({
    page,
  }, info) => {
    const folder = fixtureFolder("hear");
    const at = { host: FAKE_HOST, folder: { kind: "existing", path: folder } };
    const name = unique("Parent");
    const parent = await makeSpace(page, name, at);
    // The fake host counts as another machine, so the parent gets briefings only with full access.
    expect((await page.request.put(`/api/space-levels/${parent}`, { data: { level: "full" } })).ok()).toBe(true);
    const kids = [await makeSpace(page, unique("Kid"), at, parent), await makeSpace(page, unique("Kid"), at, parent)];
    await page.goto(`/s/${parent}`);
    await say(page, "hello", "echo: hello");

    let dialog = await openSettings(page, name);
    await pick(dialog, "Hear about subspaces", "Once enough has changed");
    await expect(dialog.getByRole("spinbutton", { name: "Turns" })).toBeVisible();
    await expect(dialog.getByText("after", { exact: true })).toBeVisible();
    await dialog.getByRole("spinbutton", { name: "Turns" }).fill("2");
    await saved(dialog);
    await page.screenshot({ path: info.outputPath("after-turns.png") });
    await dialog.getByRole("button", { name: "About Hear about subspaces" }).click();
    const card = page.getByRole("dialog", { name: "Hear about subspaces" });
    await expect(card).toContainText("Once enough has changed");
    await page.screenshot({ path: info.outputPath("info-card.png") });
    await page.keyboard.press("Escape");
    await dialog.getByRole("button", { name: "Close" }).click();

    // One turn isn't enough.
    await prompt(page, kids[0], "one");
    await settled(page, kids[0]);
    await page.waitForTimeout(1500);
    await say(page, "so far?", "echo: so far?");
    await expect(briefings(page)).toHaveCount(0);
    await prompt(page, kids[1], "two");
    await settled(page, kids[1]);
    // Posted now, but it starts no turn (task 278): it goes with your next message, covering both turns.
    await page.waitForTimeout(1500);
    await expect(briefings(page)).toHaveCount(0);
    await expect(replies(page).last()).toHaveText("echo: so far?");
    // The scripted agent echoes all it was sent, briefing included.
    await say(page, "now?", /now\?$/);
    await expect(briefings(page)).toHaveCount(1);
    await briefings(page).getByRole("button").click();
    await expect(briefings(page)).toContainText("said: echo: one");
    await expect(briefings(page)).toContainText("said: echo: two");
    await settled(page, parent);

    dialog = await openSettings(page, name);
    await pick(dialog, "Hear about subspaces", "Never");
    await saved(dialog);
    await dialog.getByRole("button", { name: "Close" }).click();
    await prompt(page, kids[0], "three");
    await prompt(page, kids[1], "four");
    await settled(page, kids[0]);
    await settled(page, kids[1]);
    await page.waitForTimeout(1500);
    expect(await (await page.request.get(`/api/spaces/${parent}/agent/briefing`)).json()).toBeNull();
    await say(page, "anything new?", "echo: anything new?");
    await expect(briefings(page)).toHaveCount(1);

    await page.reload();
    dialog = await openSettings(page, name);
    await expect(dialog.getByRole("combobox", { name: "Hear about subspaces" })).toHaveText("Never");
  });

  test("the schedule and turn count are held until valid, stored on the space and preselected after a reload", async ({
    page,
  }) => {
    const name = unique("Schedule");
    const id = await makeSpace(page, name);
    await page.goto(`/s/${id}`);
    let dialog = await openSettings(page, name);
    await pick(dialog, "Hear about subspaces", "Once enough has changed");
    const turns = dialog.getByRole("spinbutton", { name: "Turns" });
    for (const bad of ["0", "-1", "1.5"]) {
      await turns.fill(bad);
      await expect(dialog.getByRole("status")).toHaveText("Not saved");
      await expect(turns).toHaveAttribute("aria-invalid", "true");
    }
    // Nothing bad is stored: what was there, or the 10 turns the mode starts with if that saved first.
    expect([{ mode: "with-next-message" }, { mode: "after-turns", turns: 10 }]).toContainEqual(
      (await spaceOf(page, id)).settings.hearAboutSubspaces,
    );
    await turns.fill("5");
    await saved(dialog);

    await pick(dialog, "Hear about subspaces", "On a schedule");
    const schedule = dialog.getByRole("textbox", { name: "Schedule" });
    await schedule.fill("99 * * * *");
    await expect(schedule).toHaveAttribute("aria-invalid", "true");
    expect((await spaceOf(page, id)).settings.hearAboutSubspaces).toEqual({ mode: "after-turns", turns: 5 });
    await schedule.fill("*/15 9-17 * * 1-5");
    await saved(dialog);
    expect((await spaceOf(page, id)).settings.hearAboutSubspaces).toEqual({
      mode: "schedule",
      schedule: "*/15 9-17 * * 1-5",
    });

    await page.reload();
    dialog = await openSettings(page, name);
    await expect(dialog.getByRole("combobox", { name: "Hear about subspaces" })).toHaveText("On a schedule");
    await expect(dialog.getByRole("textbox", { name: "Schedule" })).toHaveValue("*/15 9-17 * * 1-5");
  });
});

test.describe("116 Permission mode and model", () => {
  test("Plan and another model: the space's first agent and a new conversation start with what settings say", async ({
    page,
  }) => {
    const name = unique("Mode");
    const id = await makeSpace(page, name, {
      host: FAKE_HOST,
      folder: { kind: "existing", path: fixtureFolder("mode") },
    });
    await page.goto(`/s/${id}`);
    let dialog = await openSettings(page, name);
    await pick(dialog, "Permission mode", "Plan");
    await saved(dialog);
    await pick(dialog, "Model", "Opus");
    await saved(dialog);
    await dialog.getByRole("button", { name: "Close" }).click();
    // No agent yet: the first message starts it with both.
    await say(page, "role", /"model":"opus".*"mode":"plan"|"mode":"plan".*"model":"opus"/);
    expect(await agentOf(page, id)).toMatchObject({ modes: { currentModeId: "plan" }, model: { current: "opus" } });

    dialog = await openSettings(page, name);
    await pick(dialog, "Permission mode", "Accept edits");
    await saved(dialog);
    await pick(dialog, "Model", "Haiku");
    await saved(dialog);
    await dialog.getByRole("button", { name: "Close" }).click();
    await newConversation(page, name);
    await say(page, "role", /"model":"haiku"/);
    expect((await agentOf(page, id))?.modes?.currentModeId).toBe("acceptEdits");

    await page.reload();
    dialog = await openSettings(page, name);
    await expect(dialog.getByRole("combobox", { name: "Permission mode" })).toHaveText("Accept edits");
    await expect(dialog.getByRole("combobox", { name: "Model" })).toHaveText("Haiku");
  });

  test("after the composer's chips switch the agent, settings and the next agent still agree", async ({ page }) => {
    const name = unique("Chips");
    const id = await makeSpace(page, name, {
      host: FAKE_HOST,
      folder: { kind: "existing", path: fixtureFolder("chips") },
      permissionMode: "plan",
      model: "opus",
    });
    await page.goto(`/s/${id}`);
    await say(page, "hello", "echo: hello");
    await chat(page).getByRole("button", { name: "Permission mode: plan" }).click();
    await page
      .getByRole("menu", { name: "Permission mode" })
      .getByRole("menuitemradio", { name: "acceptEdits" })
      .click();
    await expect(chat(page).getByRole("button", { name: "Permission mode: acceptEdits" })).toBeVisible();
    await chat(page).getByRole("button", { name: "Model: opus" }).click();
    await page.getByRole("menu", { name: "Model" }).getByRole("menuitemradio", { name: "sonnet" }).click();
    await expect(chat(page).getByRole("button", { name: "Model: sonnet" })).toBeVisible();
    // The chips' choices are the space's settings now.
    let dialog = await openSettings(page, name);
    await expect(dialog.getByRole("combobox", { name: "Permission mode" })).toHaveText("Accept edits");
    await expect(dialog.getByRole("combobox", { name: "Model" })).toHaveText("Sonnet");
    await dialog.getByRole("button", { name: "Close" }).click();

    const old = (await agentOf(page, id))?.id;
    await newConversation(page, name);
    await expect.poll(async () => (await agentOf(page, id))?.id).not.toBe(old);
    // What the settings dialog preselects is what the next agent starts with.
    expect(await agentOf(page, id)).toMatchObject({
      modes: { currentModeId: "acceptEdits" },
      model: { current: "sonnet" },
    });
    expect((await spaceOf(page, id)).settings).toMatchObject({ permissionMode: "acceptEdits", model: "sonnet" });

    // The CLI's own model from the chip is no model set.
    await chat(page).getByRole("button", { name: "Model: sonnet" }).click();
    await page.getByRole("menu", { name: "Model" }).getByRole("menuitemradio", { name: "default" }).click();
    await expect(chat(page).getByRole("button", { name: "Model: default" })).toBeVisible();
    await expect.poll(async () => (await spaceOf(page, id)).settings.model).toBeUndefined();
    await page.reload();
    dialog = await openSettings(page, name);
    await expect(dialog.getByRole("combobox", { name: "Model" })).toHaveText("Default");
    await expect(dialog.getByRole("combobox", { name: "Permission mode" })).toHaveText("Accept edits");
  });
});

test.describe("132 Agent field", () => {
  const detected = (page: Page, json: unknown) => page.route("**/api/agent-clis", (r) => r.fulfill({ json }));

  test("one ready and one logged-out CLI: both listed, the logged-out one disabled; the space uses the picked CLI; settings preselect it", async ({
    page,
  }, info) => {
    await detected(page, [
      { id: "claude", status: "ready", version: "2.1.0" },
      { id: "codex", status: "not-logged-in", version: "0.9.0" },
    ]);
    await page.goto("/");
    await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
    const form = page.getByRole("dialog", { name: "New space" });
    await expect(form.getByRole("combobox", { name: "Agent" })).toHaveText("Claude Code");
    expect(await optionsOf(form, "Agent")).toEqual(["Claude Code", "Codex · not logged in (disabled)"]);
    await form.getByRole("combobox", { name: "Agent" }).click();
    await page.screenshot({ path: info.outputPath("form-agent.png") });
    await page.getByRole("option", { name: "Codex · not logged in" }).click({ force: true });
    await expect(form.getByRole("combobox", { name: "Agent" })).toHaveText("Claude Code");
    await page.keyboard.press("Escape");
    const name = unique("Cli");
    await form.getByRole("textbox", { name: "Name" }).fill(name);
    await form.getByRole("button", { name: "Create" }).click();
    await expect(view(page, name)).toBeVisible();
    const id = new URL(page.url()).pathname.split("/").at(-1) as string;
    expect((await spaceOf(page, id)).settings.agentCli).toBe("claude");

    const dialog = await openSettings(page, name);
    await expect(dialog.getByRole("combobox", { name: "Agent" })).toHaveText("Claude Code");
    expect(await optionsOf(dialog, "Agent")).toEqual(["Claude Code", "Codex · not logged in (disabled)"]);
  });

  test("a CLI that isn't found isn't listed", async ({ page }) => {
    await detected(page, [
      { id: "claude", status: "ready", version: "2.1.0" },
      { id: "codex", status: "not-found" },
    ]);
    await page.goto("/");
    await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
    const form = page.getByRole("dialog", { name: "New space" });
    await expect.poll(() => optionsOf(form, "Agent")).toEqual(["Claude Code"]);
  });

  // Builder's decision until task 133 (Codex spaces; Claude Code only for now): a logged-in Codex
  // shows as not supported yet and can't be picked, as in Admin › Agent CLIs.
});
