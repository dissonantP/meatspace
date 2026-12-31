import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

// QA's flows for tasks 123 to 126 (Admin shell, Roles, Instructions & skills, Output styles), with
// the edge cases around them. App-wide state (the default role, CLAUDE.md, the active output style)
// is shared by the parallel projects, so only the laptop project checks it.

/** The test server's Claude folder (playwright.config.ts). */
const claude = join(tmpdir(), `meatspace-e2e-${process.env.MEATSPACE_E2E_PORT ?? 8197}`, "claude");
const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const idOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
const sections = (page: Page) => page.getByRole("navigation", { name: "Admin sections" });
const title = (page: Page) => page.locator("#ms-admin-title");
const gear = (page: Page) => page.getByRole("banner").getByRole("button", { name: "Admin" });
const isPhone = (info: { project: { name: string } }) => info.project.name === "phone";
const appWide = (info: { project: { name: string } }) => info.project.name === "laptop";
const settings = () => JSON.parse(readFileSync(join(claude, "settings.json"), "utf8"));
const ticked = (page: Page, label: string) => page.locator(".ms-row", { has: page.getByRole("img", { name: label }) });
/** Whether all of the element is inside the viewport's width, where a user can reach it. */
const onScreen = (el: ReturnType<Page["locator"]>) =>
  el.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return r.left >= 0 && r.right <= window.innerWidth;
  });

/** A list row's button: named by its name, then its description. */
const named = (name: string) => new RegExp(`^${name}( |$)`);

test.describe("123 Admin shell", () => {
  test("the gear opens Admin; sections switch; back and close return", async ({ page }, info) => {
    const space = await (await page.request.post("/api/spaces", { data: { name: unique("QA shell") } })).json();
    await page.goto(`/s/${space.id}`);
    const from = page.url();
    // The gear sits left of New space.
    const newSpace = await page.getByRole("banner").getByRole("button", { name: "New space" }).boundingBox();
    const gearBox = await gear(page).boundingBox();
    expect(newSpace && gearBox && gearBox.x < newSpace.x).toBe(true);

    await gear(page).click();
    await expect(page).toHaveURL(/\/admin$/);
    if (isPhone(info)) {
      // The list on its own, then a section full screen with a back button.
      await expect(sections(page)).toBeVisible();
      await expect(title(page)).toBeHidden();
      await sections(page).getByRole("button", { name: "Instructions & skills" }).click();
      await expect(sections(page)).toBeHidden();
      await expect(title(page)).toHaveText("Instructions & skills");
      await page.getByRole("button", { name: "All admin sections" }).click();
      await expect(sections(page)).toBeVisible();
      await expect(title(page)).toBeHidden();
      // The phone's own Back from a section goes to the list too.
      await sections(page).getByRole("button", { name: "Roles" }).click();
      await expect(title(page)).toHaveText("Roles");
      await page.goBack();
      await expect(page).toHaveURL(/\/admin$/);
      await expect(sections(page)).toBeVisible();
    } else {
      // The first section beside the list, its name the page title; switching replaces it.
      await expect(sections(page)).toBeVisible();
      await expect(title(page)).toHaveText("Overview");
      await sections(page).getByRole("button", { name: "Instructions & skills" }).click();
      await expect(page).toHaveURL(/\/admin\/instructions$/);
      await expect(title(page)).toHaveText("Instructions & skills");
      await expect(sections(page).getByRole("button", { name: "Instructions & skills" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      // Content is capped at Admin's one width, and its rows sit in panels.
      const { width, cap } = await page
        .locator(".ms-admin-section > *")
        .last()
        .evaluate((e) => ({ width: e.getBoundingClientRect().width, cap: parseFloat(getComputedStyle(e).maxWidth) }));
      expect(width).toBeLessThanOrEqual(cap + 1);
      expect(await page.locator(".ms-admin-panel").count()).toBeGreaterThan(0);
      await page.screenshot({ path: info.outputPath("instructions.png"), fullPage: true });
    }
    await sections(page).getByRole("button", { name: "Close admin" }).click();
    await expect(page).toHaveURL(from);
  });

  test("a section's address survives a reload", async ({ page }) => {
    await page.goto("/admin/instructions");
    await expect(title(page)).toHaveText("Instructions & skills");
    await page.reload();
    await expect(title(page)).toHaveText("Instructions & skills");
    await expect(page.getByRole("textbox", { name: "CLAUDE.md" })).toBeVisible();
  });

  test("the gear toggles Admin closed again", async ({ page }) => {
    await page.goto("/");
    const from = page.url();
    await gear(page).click();
    await expect(gear(page)).toHaveAttribute("aria-pressed", "true");
    await gear(page).click();
    await expect(page).toHaveURL(from);
  });
});

test.describe("124 Admin › Roles", () => {
  test("create, edit, Reload after a change on disk, delete asks first", async ({ page }, info) => {
    await page.goto("/admin/roles");
    const name = unique("QA role");
    const file = join(claude, "agents", `${idOf(name)}.md`);
    await page.getByRole("button", { name: "New role" }).click();
    const create = page.getByRole("dialog", { name: "New role" });
    // An empty name creates nothing.
    await create.getByRole("button", { name: "Create" }).click();
    await expect(create).toBeVisible();
    await create.getByRole("textbox", { name: "Name" }).fill(name);
    await create.getByRole("textbox", { name: "Description" }).fill("Checks things");
    await create.getByRole("textbox", { name: "Instructions" }).fill("Check one task.");
    await create.getByRole("button", { name: "Create" }).click();
    await expect(create).toBeHidden();
    expect(readFileSync(file, "utf8")).toContain("Check one task.");

    // The same name again is refused, with why.
    await page.getByRole("button", { name: "New role" }).click();
    await create.getByRole("textbox", { name: "Name" }).fill(name);
    await create.getByRole("button", { name: "Create" }).click();
    await expect(create).toContainText("already exists");
    await create.getByRole("button", { name: "Cancel" }).click();

    // The dialog shows name, instructions, description, model, permission mode and tools.
    await page.getByRole("button", { name: named(name) }).click();
    const edit = page.getByRole("dialog", { name });
    for (const field of ["Name", "Description", "Instructions"])
      await expect(edit.getByRole("textbox", { name: field })).toBeVisible();
    await expect(edit.getByRole("combobox", { name: "Model" })).toBeVisible();
    await expect(edit.getByRole("combobox", { name: "Permission mode" })).toBeVisible();
    await expect(edit.getByRole("group", { name: "Tools" })).toBeVisible();
    await edit.getByRole("textbox", { name: "Instructions" }).fill("Check one task carefully.");
    await expect(edit.getByRole("status")).toHaveText("Saved");
    expect(readFileSync(file, "utf8")).toContain("Check one task carefully.");

    // Changed on disk while open: the next save says so, and Reload shows the file.
    writeFileSync(file, readFileSync(file, "utf8").replace("carefully.", "from disk."));
    await edit.getByRole("textbox", { name: "Instructions" }).fill("Typed over.");
    await expect(edit.getByRole("alert")).toContainText("Not saved");
    await edit.getByRole("button", { name: "Reload" }).click();
    await expect(edit.getByRole("textbox", { name: "Instructions" })).toHaveValue(/from disk\./);
    expect(readFileSync(file, "utf8")).toContain("from disk.");

    // An empty name is held back, not saved.
    await edit.getByRole("textbox", { name: "Name" }).fill("");
    await expect(edit.getByRole("status")).toHaveText("Not saved");
    expect(readFileSync(file, "utf8")).toContain(`name: ${name}`);
    await edit.getByRole("textbox", { name: "Name" }).fill(name);
    await expect(edit.getByRole("status")).toHaveText("Saved");

    // Delete asks first; Cancel keeps it.
    await edit.getByRole("button", { name: "Delete" }).click();
    const confirm = page.getByRole("dialog", { name: `Delete ${name}?` });
    if (isPhone(info)) {
      // A question is a sheet at the bottom on a phone, not a blank full screen.
      const box = await confirm.boundingBox();
      expect(box?.height).toBeLessThan((page.viewportSize()?.height ?? 0) / 2);
    }
    await confirm.getByRole("button", { name: "Cancel" }).click();
    expect(existsSync(file)).toBe(true);
    await page.getByRole("button", { name: named(name) }).click();
    await edit.getByRole("button", { name: "Delete" }).click();
    await confirm.getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("button", { name: named(name) })).toBeHidden();
    expect(existsSync(file)).toBe(false);
  });

  test("fields the dialog doesn't show are kept on save", async ({ page }) => {
    const id = idOf(unique("qa keep"));
    const file = join(claude, "agents", `${id}.md`);
    mkdirSync(join(claude, "agents"), { recursive: true });
    writeFileSync(
      file,
      `---\nname: ${id}\ndescription: Keeps\ncolor: blue\nmodel: opus\ntools: Read, Grep\n---\n\nOld.\n`,
    );
    await page.goto("/admin/roles");
    await page.getByRole("button", { name: named(id) }).click();
    const edit = page.getByRole("dialog", { name: id });
    await edit.getByRole("textbox", { name: "Instructions" }).fill("New.");
    await expect(edit.getByRole("status")).toHaveText("Saved");
    const text = readFileSync(file, "utf8");
    expect(text).toContain("color: blue");
    expect(text).toContain("model: opus");
    expect(text).toMatch(/tools:.*Read.*Grep|tools:\s*\n\s*- Read\s*\n\s*- Grep/);
    expect(text).toContain("New.");
  });

  test("a partly on tool group says what it has, and clicks go round back to it", async ({ page }) => {
    const id = idOf(unique("qa tools"));
    const file = join(claude, "agents", `${id}.md`);
    mkdirSync(join(claude, "agents"), { recursive: true });
    writeFileSync(file, `---\nname: ${id}\ndescription: Some\ntools: Read, Grep, Bash\n---\n\nDo.\n`);
    await page.goto("/admin/roles");
    await page.getByRole("button", { name: named(id) }).click();
    const edit = page.getByRole("dialog", { name: id });
    await expect(edit.getByRole("checkbox", { name: "Run commands" })).toBeChecked();
    const read = edit.getByRole("checkbox", { name: "Read and search" });
    await expect(read).toBeChecked({ indeterminate: true });
    await expect(read).toHaveAccessibleDescription("Only Read and Grep");
    await read.click();
    await expect(read).toBeChecked();
    await read.click();
    await expect(read).not.toBeChecked();
    await read.click();
    await expect(read).toBeChecked({ indeterminate: true });
    await expect(edit.getByRole("status")).toHaveText("Saved");
    expect(readFileSync(file, "utf8")).not.toContain("Glob");
    expect(readFileSync(file, "utf8")).toContain("Grep");
  });

  test("a file that doesn't parse is marked, says why, and can be deleted", async ({ page }) => {
    const id = idOf(unique("qa broken"));
    const file = join(claude, "agents", `${id}.md`);
    mkdirSync(join(claude, "agents"), { recursive: true });
    writeFileSync(file, "---\nname: [oops\n---\n");
    await page.goto("/admin/roles");
    const row = page.locator(".ms-row", { hasText: id });
    await expect(row.getByRole("img", { name: "Broken" })).toBeVisible();
    await row.click();
    const dialog = page.getByRole("dialog", { name: id });
    await expect(dialog).toContainText("doesn't parse");
    await dialog.getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: `Delete ${id}?` })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(row).toBeHidden();
    expect(existsSync(file)).toBe(false);
  });

  test("the default role: the star moves, a new space gets it, deleting it clears it", async ({ page }, info) => {
    test.skip(!appWide(info), "the default role is app-wide");
    const first = unique("QA first");
    const second = unique("QA second");
    for (const n of [first, second])
      await page.request.post("/api/roles", { data: { id: idOf(n), name: n, prompt: "" } });
    await page.goto("/admin/roles");
    const makeDefault = async (name: string) => {
      await page.getByRole("button", { name: named(name) }).click();
      const d = page.getByRole("dialog", { name });
      await d.getByRole("switch", { name: "Default role for new spaces" }).check();
      await d.getByRole("button", { name: "Close" }).click();
    };
    await makeDefault(first);
    await expect(ticked(page, "Default role")).toHaveText(first);
    await makeDefault(second);
    await expect(ticked(page, "Default role")).toHaveText(second);
    await page.reload();
    await expect(ticked(page, "Default role")).toHaveText(second);
    const space = await (await page.request.post("/api/spaces", { data: { name: unique("QA space") } })).json();
    expect(space.settings.role).toBe(idOf(second));

    // Deleting the default role leaves no star, and new spaces get no role.
    await page.getByRole("button", { name: named(second) }).click();
    await page.getByRole("dialog", { name: second }).getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: `Delete ${second}?` })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.getByRole("img", { name: "Default role" })).toHaveCount(0);
    const after = await (await page.request.post("/api/spaces", { data: { name: unique("QA space") } })).json();
    expect(after.settings.role).toBeUndefined();
  });
});

test.describe("125 Admin › Instructions & skills", () => {
  test("CLAUDE.md saves as you type, survives a reload, and offers a reachable Reload after a change on disk", async ({
    page,
  }, info) => {
    test.skip(!appWide(info), "CLAUDE.md is app-wide");
    await page.goto("/admin/instructions");
    const md = page.getByRole("textbox", { name: "CLAUDE.md" });
    const region = page.getByRole("region", { name: "CLAUDE.md" });
    const file = join(claude, "CLAUDE.md");
    const line = unique("QA line");
    await md.fill(line);
    await expect(region.getByRole("status")).toHaveText("Saved");
    await expect.poll(() => readFileSync(file, "utf8")).toBe(line);
    await page.reload();
    await expect(md).toHaveValue(line);

    // At each width (CLAUDE.md is shared, so one project goes through them all): changed on disk while
    // open, the next save says so, and Reload, which a user can see and reach, shows the file.
    for (const width of [1440, 2360, 720, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await page.reload();
      await expect(md).toHaveValue(/QA line/);
      writeFileSync(file, `${readFileSync(file, "utf8")}\nfrom disk ${width}`);
      await md.fill(`${await md.inputValue()}\ntyped`);
      await expect(region.getByRole("alert")).toContainText("Not saved");
      const reload = region.getByRole("button", { name: "Reload" });
      await page.screenshot({ path: info.outputPath(`claude-md-conflict-${width}.png`) });
      expect(await onScreen(reload), `Reload on screen at ${width}`).toBe(true);
      await reload.click();
      await expect(md).toHaveValue(new RegExp(`from disk ${width}`));
    }
  });

  test("create a skill and edit it; bad names are refused; delete asks first", async ({ page }) => {
    await page.goto("/admin/instructions");
    await page.getByRole("button", { name: "New skill" }).click();
    const create = page.getByRole("dialog", { name: "New skill" });
    for (const bad of ["Has Spaces", "../escape"]) {
      await create.getByRole("textbox", { name: "Name" }).fill(bad);
      await create.getByRole("textbox", { name: "When to use it" }).fill("x");
      await create.getByRole("button", { name: "Create" }).click();
      await expect(create).toBeVisible();
    }
    const name = idOf(unique("qa-skill"));
    await create.getByRole("textbox", { name: "Name" }).fill(name);
    // A skill needs its description.
    await create.getByRole("textbox", { name: "When to use it" }).fill("");
    await create.getByRole("button", { name: "Create" }).click();
    await expect(create).toBeVisible();
    expect(existsSync(join(claude, "skills", name))).toBe(false);
    await create.getByRole("textbox", { name: "When to use it" }).fill("When checking");
    await create.getByRole("textbox", { name: "Instructions" }).fill("Check it.");
    await create.getByRole("button", { name: "Create" }).click();
    await expect(create).toBeHidden();
    const file = join(claude, "skills", name, "SKILL.md");
    expect(readFileSync(file, "utf8")).toBe(`---\nname: ${name}\ndescription: When checking\n---\n\nCheck it.\n`);

    // The same name again is refused.
    await page.getByRole("button", { name: "New skill" }).click();
    await create.getByRole("textbox", { name: "Name" }).fill(name);
    await create.getByRole("textbox", { name: "When to use it" }).fill("again");
    await create.getByRole("button", { name: "Create" }).click();
    await expect(create).toContainText("already a skill or hook");
    await create.getByRole("button", { name: "Cancel" }).click();

    // Edit, with other frontmatter kept.
    writeFileSync(file, `---\nname: ${name}\ndescription: When checking\nallowed-tools: Bash\n---\n\nCheck it.\n`);
    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    const edit = page.getByRole("dialog", { name });
    await edit.getByRole("textbox", { name: "When to use it" }).fill("When checking twice");
    await edit.getByRole("textbox", { name: "Instructions" }).fill("Check it twice.");
    await expect(edit.getByRole("status")).toHaveText("Saved");
    await expect
      .poll(() => readFileSync(file, "utf8"))
      .toBe(`---\nname: ${name}\ndescription: When checking twice\nallowed-tools: Bash\n---\n\nCheck it twice.\n`);
    await edit.getByRole("button", { name: "Close" }).click();
    await expect(page.getByRole("button", { name: new RegExp(`^${name}`) })).toContainText("When checking twice");

    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await edit.getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: `Delete ${name}?` })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.getByRole("button", { name: new RegExp(`^${name}`) })).toBeHidden();
    expect(existsSync(join(claude, "skills", name))).toBe(false);
  });
});

test.describe("126 Output styles", () => {
  test("create a style and edit it; a broken file is listed with why", async ({ page }) => {
    await page.goto("/admin/instructions");
    const name = unique("QA style");
    const file = join(claude, "output-styles", `${idOf(name)}.md`);
    await page.getByRole("button", { name: "New output style" }).click();
    const create = page.getByRole("dialog", { name: "New output style" });
    await create.getByRole("textbox", { name: "Name" }).fill(name);
    await create.getByRole("textbox", { name: "Description" }).fill("Plain");
    await create.getByRole("textbox", { name: "Instructions" }).fill("Be plain.");
    await create.getByRole("button", { name: "Create" }).click();
    await expect(create).toBeHidden();
    expect(readFileSync(file, "utf8")).toBe(`---\nname: ${name}\ndescription: Plain\n---\n\nBe plain.\n`);
    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    const edit = page.getByRole("dialog", { name });
    await edit.getByRole("textbox", { name: "Instructions" }).fill("Be plainer.");
    await expect(edit.getByRole("status")).toHaveText("Saved");
    await expect.poll(() => readFileSync(file, "utf8")).toContain("Be plainer.");
    await edit.getByRole("button", { name: "Close" }).click();

    const broken = idOf(unique("qa-broken-style"));
    writeFileSync(join(claude, "output-styles", `${broken}.md`), "---\nname: [oops\n---\nbody\n");
    await page.reload();
    const row = page.locator(".ms-row", { hasText: broken });
    await expect(row.getByRole("img", { name: "Broken" })).toBeVisible();
    await expect(row).toContainText("doesn't parse");
  });

  test("make a style active: settings.json names it and keeps the rest; Default takes it out", async ({
    page,
  }, info) => {
    test.skip(!appWide(info), "the active style is app-wide");
    writeFileSync(join(claude, "settings.json"), `${JSON.stringify({ ...safeSettings(), model: "opus" })}\n`);
    await page.goto("/admin/instructions");
    const name = unique("QA active");
    await page.getByRole("button", { name: "New output style" }).click();
    const create = page.getByRole("dialog", { name: "New output style" });
    await create.getByRole("textbox", { name: "Name" }).fill(name);
    await create.getByRole("textbox", { name: "Instructions" }).fill("Short.");
    await create.getByRole("switch", { name: "Active" }).check();
    await create.getByRole("button", { name: "Create" }).click();
    await expect(create).toBeHidden();
    expect(settings()).toMatchObject({ outputStyle: name, model: "opus" });
    await expect(ticked(page, "Active")).toHaveText(name);
    await page.reload();
    await expect(ticked(page, "Active")).toHaveText(name);

    // Switched off in its dialog: back to Default, with the setting removed.
    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    const edit = page.getByRole("dialog", { name });
    await edit.getByRole("switch", { name: "Active" }).uncheck();
    await expect.poll(() => settings().outputStyle).toBeUndefined();
    expect(settings().model).toBe("opus");
    await edit.getByRole("button", { name: "Close" }).click();
    await expect(ticked(page, "Active")).toHaveText(/^Default/);

    // A built-in one can be active.
    await page.getByRole("button", { name: /^Learning/ }).click();
    await page.getByRole("dialog", { name: "Learning" }).getByRole("switch", { name: "Active" }).check();
    await expect.poll(() => settings().outputStyle).toBe("Learning");
    await page.getByRole("dialog", { name: "Learning" }).getByRole("button", { name: "Close" }).click();
    await expect(ticked(page, "Active")).toHaveText(/^Learning/);

    // Deleting the active style leaves one style shown as active, matching settings.json.
    await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
    await edit.getByRole("switch", { name: "Active" }).check();
    await expect.poll(() => settings().outputStyle).toBe(name);
    await edit.getByRole("button", { name: "Delete" }).click();
    await page
      .getByRole("dialog", { name: `Delete ${name}?` })
      .getByRole("button", { name: "Delete" })
      .click();
    await expect(page.getByRole("button", { name: new RegExp(`^${name}`) })).toBeHidden();
    await expect(ticked(page, "Active")).toHaveCount(1);
  });

  test("a style named like a built-in one doesn't make two rows active", async ({ page }, info) => {
    test.skip(!appWide(info), "the active style is app-wide");
    await page.goto("/admin/instructions");
    const create = page.getByRole("dialog", { name: "New output style" });
    // A style named like a built-in one doesn't make two rows active at once.
    await page.getByRole("button", { name: "New output style" }).click();
    await create.getByRole("textbox", { name: "Name" }).fill("Explanatory");
    await create.getByRole("textbox", { name: "Instructions" }).fill("Mine.");
    await create.getByRole("button", { name: "Create" }).click();
    // Refused or made: either way, at most one Explanatory may then show as active.
    await expect(create)
      .toBeHidden({ timeout: 3000 })
      .catch(() => create.getByRole("button", { name: "Cancel" }).click());
    await page
      .getByRole("button", { name: /^Explanatory/ })
      .first()
      .click();
    await page.getByRole("dialog", { name: "Explanatory" }).getByRole("switch", { name: "Active" }).check();
    await page.getByRole("dialog", { name: "Explanatory" }).getByRole("button", { name: "Close" }).click();
    await expect(ticked(page, "Active")).toHaveCount(1);
  });
});

/** settings.json as it is now, or nothing. */
function safeSettings(): Record<string, unknown> {
  try {
    return settings();
  } catch {
    return {};
  }
}
