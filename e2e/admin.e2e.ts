import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

/** The test server's Claude folder (playwright.config.ts). */
const claude = join(tmpdir(), `meatspace-e2e-${process.env.MEATSPACE_E2E_PORT ?? 8197}`, "claude");
const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const idOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const sections = (page: Page) => page.getByRole("navigation", { name: "Admin sections" });
const title = (page: Page) => page.locator("#ms-admin-title");
const phone = (info: { project: { name: string } }) => info.project.name === "phone";

/** Opens Admin from the gear, on `section` if given. */
async function openAdmin(page: Page, section?: string) {
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "Admin" }).click();
  if (section) await sections(page).getByRole("button", { name: section }).click();
}

test("the gear opens Admin, sections switch, and closing goes back to the space", async ({ page }, info) => {
  await page.goto("/");
  const space = page.url();
  await page.getByRole("banner").getByRole("button", { name: "Admin" }).click();
  await expect(page).toHaveURL(/\/admin$/);
  await expect(page.getByRole("banner").getByRole("button", { name: "Admin" })).toHaveAttribute("aria-pressed", "true");
  if (phone(info)) {
    // The list first; a section on its own; back to the list.
    await expect(title(page)).toBeHidden();
    await sections(page).getByRole("button", { name: "Roles" }).click();
    await expect(sections(page)).toBeHidden();
    await expect(title(page)).toHaveText("Roles");
    await page.screenshot({ path: info.outputPath("section.png") });
    await page.getByRole("button", { name: "All admin sections" }).click();
    await expect(sections(page)).toBeVisible();
  } else {
    // The first section beside the list.
    await expect(title(page)).toHaveText("Overview");
    await expect(sections(page).getByRole("button", { name: "Overview" })).toHaveAttribute("aria-current", "true");
    await sections(page).getByRole("button", { name: "Instructions & skills" }).click();
    await expect(title(page)).toHaveText("Instructions & skills");
    await page.screenshot({ path: info.outputPath("section.png") });
  }
  await sections(page).getByRole("button", { name: "Close admin" }).click();
  await expect(page).toHaveURL(space);
});

test("roles: create one, edit it, make it the default, delete another", async ({ page }, info) => {
  // The default role is app-wide, so only one project at a time can check where it is.
  const checkDefault = info.project.name === "laptop";
  await openAdmin(page, "Roles");
  const name = unique("Role");
  const id = idOf(name);
  const file = join(claude, "agents", `${id}.md`);

  await page.getByRole("button", { name: "New role" }).click();
  const create = page.getByRole("dialog", { name: "New role" });
  await create.getByRole("textbox", { name: "Name" }).fill(name);
  await create.getByRole("textbox", { name: "Instructions" }).fill("Build one task.");
  await create.getByRole("button", { name: "Create" }).click();
  await expect(create).toBeHidden();
  expect(readFileSync(file, "utf8")).toContain("Build one task.");

  // Editing saves as you type.
  await page.getByRole("button", { name, exact: true }).click();
  const edit = page.getByRole("dialog", { name });
  await edit.getByRole("textbox", { name: "Instructions" }).fill("Build one task, then hand off.");
  await expect(edit.getByRole("status")).toHaveText("Saved");
  await expect.poll(() => readFileSync(file, "utf8")).toContain("then hand off.");
  await page.screenshot({ path: info.outputPath("role.png") });

  // The star moves to it, and a new space gets it.
  if (checkDefault) {
    await edit.getByRole("switch", { name: "Default role for new spaces" }).check();
    await edit.getByRole("button", { name: "Close" }).click();
    const star = page.getByRole("img", { name: "Default role" });
    await expect(star).toHaveCount(1);
    await expect(page.locator(".ms-row", { has: star })).toHaveText(name);
    const space = await (await page.request.post("/api/spaces", { data: { name: unique("Space") } })).json();
    expect(space.settings.role).toBe(id);
  } else await edit.getByRole("button", { name: "Close" }).click();

  // Delete asks first.
  const other = unique("Other");
  await page.request.post("/api/roles", { data: { id: idOf(other), name: other, prompt: "" } });
  await page.reload();
  await page.getByRole("button", { name: other, exact: true }).click();
  // Delete right after an edit: it goes by the file as just saved.
  const otherDialog = page.getByRole("dialog", { name: other });
  await otherDialog.getByRole("textbox", { name: "Instructions" }).fill("Soon gone.");
  await expect(otherDialog.getByRole("status")).toHaveText("Saved");
  await otherDialog.getByRole("button", { name: "Delete" }).click();
  await page
    .getByRole("dialog", { name: `Delete ${other}?` })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page.getByRole("button", { name: other, exact: true })).toBeHidden();
  expect(existsSync(join(claude, "agents", `${idOf(other)}.md`))).toBe(false);
});

test("instructions: edit CLAUDE.md, create a skill and edit it", async ({ page }, info) => {
  await openAdmin(page, "Instructions & skills");
  // CLAUDE.md is app-wide, so only one project at a time edits it.
  if (info.project.name === "laptop") {
    const line = unique("Keep replies short");
    await page.getByRole("textbox", { name: "CLAUDE.md" }).fill(line);
    await expect(page.getByRole("region", { name: "CLAUDE.md" }).getByRole("status")).toHaveText("Saved");
    await expect.poll(() => readFileSync(join(claude, "CLAUDE.md"), "utf8")).toBe(line);
  }

  const name = idOf(unique("skill"));
  await page.getByRole("button", { name: "New skill" }).click();
  const create = page.getByRole("dialog", { name: "New skill" });
  await create.getByRole("textbox", { name: "Name" }).fill(name);
  await create.getByRole("textbox", { name: "When to use it" }).fill("When printing");
  await create.getByRole("textbox", { name: "Instructions" }).fill("Use lp.");
  await create.getByRole("button", { name: "Create" }).click();
  await expect(create).toBeHidden();
  const file = join(claude, "skills", name, "SKILL.md");
  expect(readFileSync(file, "utf8")).toBe(`---\nname: ${name}\ndescription: When printing\n---\n\nUse lp.\n`);

  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
  const edit = page.getByRole("dialog", { name });
  await expect(edit.getByRole("textbox", { name: "Instructions" })).toHaveValue("Use lp.\n");
  await edit.getByRole("textbox", { name: "Instructions" }).fill("Use lp -d receipt.");
  await expect(edit.getByRole("status")).toHaveText("Saved");
  await expect.poll(() => readFileSync(file, "utf8")).toContain("Use lp -d receipt.");
  await page.screenshot({ path: info.outputPath("skill.png") });
  await edit.getByRole("button", { name: "Close" }).click();
  await page.screenshot({ path: info.outputPath("instructions.png"), fullPage: true });
});

test("output styles: create one and make it active, edit it", async ({ page }, info) => {
  // The active style is app-wide, so only one project at a time can check which it is.
  const activate = info.project.name === "laptop";
  await openAdmin(page, "Instructions & skills");
  const name = unique("Terse");
  await page.getByRole("button", { name: "New output style" }).click();
  const create = page.getByRole("dialog", { name: "New output style" });
  await create.getByRole("textbox", { name: "Name" }).fill(name);
  await create.getByRole("textbox", { name: "Description" }).fill("Short replies");
  await create.getByRole("textbox", { name: "Instructions" }).fill("Keep it short.");
  if (activate) await create.getByRole("switch", { name: "Active" }).check();
  await create.getByRole("button", { name: "Create" }).click();
  await expect(create).toBeHidden();
  const file = join(claude, "output-styles", `${idOf(name)}.md`);
  expect(readFileSync(file, "utf8")).toContain("Keep it short.");
  const row = page.getByRole("button", { name: new RegExp(`^${name}`) });
  if (activate) {
    // New agents read it from the Claude folder's settings.
    expect(JSON.parse(readFileSync(join(claude, "settings.json"), "utf8")).outputStyle).toBe(name);
    await expect(page.locator(".ms-row", { has: page.getByRole("img", { name: "Active" }) })).toHaveText(
      `${name} Short replies`,
    );
  }

  await row.click();
  const edit = page.getByRole("dialog", { name });
  await edit.getByRole("textbox", { name: "Instructions" }).fill("Shorter.");
  await expect(edit.getByRole("status")).toHaveText("Saved");
  await expect.poll(() => readFileSync(file, "utf8")).toContain("Shorter.");
  await edit.getByRole("button", { name: "Close" }).click();

  // A built-in style can be made active instead.
  if (!activate) return;
  await page.getByRole("button", { name: /^Explanatory/ }).click();
  await page.getByRole("dialog", { name: "Explanatory" }).getByRole("switch", { name: "Active" }).check();
  await expect
    .poll(() => JSON.parse(readFileSync(join(claude, "settings.json"), "utf8")).outputStyle)
    .toBe("Explanatory");
});

test("All schedules keeps a long name readable, with its space and schedule", async ({ page }) => {
  const space = await (
    await page.request.post("/api/spaces", { data: { name: unique("Quarterly reporting pipeline") } })
  ).json();
  const name = unique("Weekly review of income");
  const made = await page.request.post("/api/tasks", {
    data: { name, spaceId: space.id, schedule: "30 8 * * 1", action: { kind: "prompt", text: "Review." } },
  });
  const { id } = await made.json();
  try {
    await openAdmin(page, "Schedules");
    const row = page.getByRole("row", { name: `Edit ${name}` });
    // Shown once: in its own column where the table has room, else under the name.
    for (const text of [space.name, "Every Monday at 8:30"])
      await expect(row.getByText(text).filter({ visible: true })).toHaveCount(1);
    // The whole name: nothing of it cut off, on as many lines as it takes (two at most).
    const cut = await row
      .locator(".ms-task-title")
      .evaluate((e) => e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1);
    expect(cut).toBe(false);
  } finally {
    await page.request.delete(`/api/tasks/${id}`);
  }
});

test("an old address lands on the page that has its settings now", async ({ page }) => {
  for (const [old, now, title] of [
    ["app", "appearance", "Appearance"],
    ["account", "general", "General"],
    ["spaces-folder", "general", "General"],
    ["allowed-folders", "general", "General"],
  ]) {
    await page.goto(`/admin/${old}`);
    await expect(page.locator("#ms-admin-title")).toHaveText(title as string);
    await expect(page).toHaveURL(new RegExp(`/admin/${now}$`));
  }
});
