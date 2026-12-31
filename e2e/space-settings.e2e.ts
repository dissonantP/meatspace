import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { projectsFixture as projects } from "../playwright.config";

// Space settings (tasks 114, 115, 116): opened from the title's ⋯ and from a row's ⋯, saved as you change them.

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const settings = (page: Page, name: string) => page.getByRole("dialog", { name });

async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

async function makeSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  return ((await res.json()) as { id: string }).id;
}

const settingsOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { name: string; settings: Record<string, unknown> })
    .settings;

/** Picks `option` from the select labelled `label` in the dialog. */
async function pick(dialog: ReturnType<typeof settings>, label: string, option: string) {
  await dialog.getByRole("combobox", { name: label }).click();
  await dialog.page().getByRole("option", { name: option, exact: true }).click();
}

/** Opens `item` from the ⋯ menu of `where` (the space's title region or a navigator row). */
async function fromMenu(where: Locator, item: string) {
  await where.getByRole("button", { name: "More" }).click();
  await where.page().getByRole("menuitem", { name: item }).click();
}

const saved = (dialog: ReturnType<typeof settings>) => expect(dialog.getByRole("status")).toHaveText("Saved");

test("rename from the title's ⋯ › Settings: the navigator and a child's breadcrumb update", async ({ page }, info) => {
  const name = unique("Settings");
  const id = await makeSpace(page, name);
  const child = unique("Child");
  const childId = await makeSpace(page, child, id);
  await page.goto(`/s/${id}`);
  const view = page.getByRole("region", { name, exact: true });
  await fromMenu(view, "Settings");
  const dialog = settings(page, name);
  await expect(dialog.getByRole("textbox", { name: "Name" })).toHaveValue(name);
  await page.screenshot({ path: info.outputPath("settings.png") });

  const renamed = unique("Renamed");
  await dialog.getByRole("textbox", { name: "Name" }).fill(renamed);
  // Its title is the saved name.
  const after = settings(page, renamed);
  await saved(after);
  await after.getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("heading", { name: renamed })).toBeVisible();
  await showNavigator(page);
  await expect(navigator(page).getByRole("button", { name: renamed, exact: true })).toBeVisible();

  await page.goto(`/s/${childId}`);
  if (info.project.name !== "phone")
    await expect(page.getByRole("navigation", { name: "Parent spaces", exact: true })).toContainText(renamed);
});

test("Rename in the title's ⋯, for Home too; no settings icon beside the title", async ({ page }, info) => {
  const name = unique("Rename");
  const id = await makeSpace(page, name);
  await page.goto(`/s/${id}`);
  const view = page.getByRole("region", { name, exact: true });
  await expect(view.getByRole("button", { name: "Space settings" })).toHaveCount(0);
  await fromMenu(view, "Rename");
  const dialog = page.getByRole("dialog", { name: `Rename ${name}` });
  const field = dialog.getByRole("textbox", { name: "Name" });
  await expect(field).toHaveValue(name);
  await page.screenshot({ path: info.outputPath("rename.png") });
  const renamed = unique("Renamed");
  await field.fill(renamed);
  await field.press("Enter");
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: renamed })).toBeVisible();
  expect(((await (await page.request.get(`/api/spaces/${id}`)).json()) as { name: string }).name).toBe(renamed);

  // Home can be renamed too; Cancel leaves it as it was.
  await page.goto("/s/home");
  await fromMenu(page.getByRole("region", { name: "local", exact: true }), "Rename");
  await page.getByRole("dialog", { name: "Rename local" }).getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByRole("heading", { name: "local" })).toBeVisible();
});

test("from a row's ⋯: role, mode and model, and a folder picked in the browser", async ({ page }) => {
  const role = unique("role").toLowerCase().replace(/\s/g, "-");
  await page.request.post("/api/roles", { data: { id: role, name: role, prompt: "" } });
  const folder = join(projects, unique("pick").replace(/\s/g, "-"));
  mkdirSync(folder, { recursive: true });
  const name = unique("Row");
  const id = await makeSpace(page, name);

  await page.goto(`/s/${id}`);
  await showNavigator(page);
  const row = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  await row.hover();
  await fromMenu(row, "Settings");
  const dialog = settings(page, name);

  await pick(dialog, "Role", role);
  await saved(dialog);
  await pick(dialog, "Permission mode", "Plan");
  await saved(dialog);
  await pick(dialog, "Model", "Opus");
  await saved(dialog);
  await dialog.getByRole("button", { name: "Browse…" }).click();
  const browser = page.getByRole("dialog", { name: "Pick a folder" });
  await browser.getByRole("button", { name: "Expand projects" }).click();
  const base = folder.split("/").at(-1) as string;
  await browser.getByRole("button", { name: base, exact: true }).click();
  await browser.getByRole("button", { name: `Choose ${base}` }).click();
  await expect(dialog.getByRole("textbox", { name: "Folder" })).toHaveValue(folder);
  await saved(dialog);

  expect(await settingsOf(page, id)).toMatchObject({
    role,
    permissionMode: "plan",
    model: "opus",
    folder: { kind: "existing", path: folder },
  });
});

test("the folder is typed as a path, spaces and all, and saved once left; only Browse opens the folder browser", async ({
  page,
}) => {
  // A name with a space in it, typed key by key.
  const folder = join(projects, unique("typed"));
  mkdirSync(folder, { recursive: true });
  const name = unique("Typed");
  const id = await makeSpace(page, name);
  await page.goto(`/s/${id}`);
  await fromMenu(page.getByRole("region", { name, exact: true }), "Settings");
  const dialog = settings(page, name);
  const field = dialog.getByRole("textbox", { name: "Folder" });
  await field.click();
  await expect(page.getByRole("dialog", { name: "Pick a folder" })).toHaveCount(0);
  await field.fill("");
  await field.pressSequentially(folder);
  await expect(field).toHaveValue(folder);
  // Nothing half-typed is saved: only once the field is left.
  expect(await settingsOf(page, id)).not.toMatchObject({ folder: { path: folder } });
  await field.press("Enter");
  await expect.poll(() => settingsOf(page, id)).toMatchObject({ folder: { kind: "existing", path: folder } });
  await saved(dialog);
  // Emptied, it isn't saved: it's still the folder typed.
  await field.fill("");
  await field.press("Tab");
  await expect(field).toHaveAttribute("aria-invalid", "true");
  await expect(dialog.getByRole("status")).toHaveText("Not saved");
  expect(await settingsOf(page, id)).toMatchObject({ folder: { kind: "existing", path: folder } });
});

test("hear about subspaces: after N turns and a schedule, held until valid; the info card", async ({ page }, info) => {
  const name = unique("Hear");
  const id = await makeSpace(page, name);
  await page.goto(`/s/${id}`);
  await fromMenu(page.getByRole("region", { name, exact: true }), "Settings");
  const dialog = settings(page, name);

  await pick(dialog, "Hear about subspaces", "Once enough has changed");
  // A picked mode starts with its field filled in (10 turns), so it saves at once.
  await expect(dialog.getByRole("spinbutton", { name: "Turns" })).toHaveValue("10");
  await dialog.getByRole("spinbutton", { name: "Turns" }).fill("2");
  await saved(dialog);
  expect((await settingsOf(page, id)).hearAboutSubspaces).toEqual({ mode: "after-turns", turns: 2 });
  await page.screenshot({ path: info.outputPath("after-turns.png") });

  await pick(dialog, "Hear about subspaces", "On a schedule");
  const schedule = dialog.getByRole("textbox", { name: "Schedule" });
  await schedule.fill("nope");
  await expect(schedule).toHaveAttribute("aria-invalid", "true");
  await schedule.fill("0 9 * * *");
  await saved(dialog);
  expect((await settingsOf(page, id)).hearAboutSubspaces).toEqual({ mode: "schedule", schedule: "0 9 * * *" });

  await pick(dialog, "Hear about subspaces", "Never");
  await saved(dialog);
  expect((await settingsOf(page, id)).hearAboutSubspaces).toEqual({ mode: "never" });

  await dialog.getByRole("button", { name: "About Hear about subspaces" }).click();
  await expect(page.getByRole("dialog", { name: "Hear about subspaces" })).toContainText("bookmark");
  await page.screenshot({ path: info.outputPath("info.png") });
});

test("agent: the found CLIs, one not logged in shown but not pickable, in the form and in settings", async ({
  page,
}, info) => {
  // Detection is the server's (task 131); here it finds Claude ready and Codex logged out.
  await page.route("**/api/agent-clis", (route) =>
    route.fulfill({
      json: [
        { id: "claude", status: "ready", version: "2.1.0" },
        { id: "codex", status: "not-logged-in", version: "0.9.0" },
      ],
    }),
  );
  await page.goto("/");
  await page.getByRole("button", { name: "New space", exact: true }).first().click();
  const form = page.getByRole("dialog", { name: "New space" });
  const agent = form.getByRole("combobox", { name: "Agent" });
  await expect(agent).toHaveText("Claude Code");
  await agent.click();
  const codex = page.getByRole("option", { name: "Codex · not logged in" });
  await expect(codex).toHaveAttribute("aria-disabled", "true");
  await page.screenshot({ path: info.outputPath("agent-options.png") });
  await codex.click({ force: true });
  await expect(agent).toHaveText("Claude Code");
  await page.keyboard.press("Escape");

  const name = unique("Agent");
  await form.getByRole("textbox", { name: "Name" }).fill(name);
  await form.getByRole("button", { name: "Create" }).click();
  const view = page.getByRole("region", { name, exact: true });
  await expect(view).toBeVisible();
  const id = new URL(page.url()).pathname.split("/").at(-1) as string;
  expect((await settingsOf(page, id)).agentCli).toBe("claude");

  await fromMenu(view, "Settings");
  const dialog = settings(page, name);
  await expect(dialog.getByRole("combobox", { name: "Agent" })).toHaveText("Claude Code");
  await dialog.getByRole("combobox", { name: "Agent" }).click();
  await expect(page.getByRole("option", { name: "Codex · not logged in" })).toHaveAttribute("aria-disabled", "true");
});
