import { expect, type FrameLocator, type Locator, type Page, type TestInfo, test } from "@playwright/test";
import { unexpected } from "./editor-errors";

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The editor's frame, once it has loaded the workflow; errors in it are collected in `errors`. */
async function editor(page: Page) {
  const frame = page.frameLocator('iframe[title="Workflow editor"]');
  await expect(frame.locator(".react-flow__node").first()).toBeVisible({ timeout: 30_000 });
  return frame;
}

/**
 * Opens the palette, which starts folded away in a narrow frame; one as narrow as a phone's opens it
 * from its list of steps.
 */
async function unfoldPalette(frame: FrameLocator) {
  const add = frame.getByRole("button", { name: "Add step" });
  const unfold = frame.locator("button:has(svg.lucide-panel-left-open)");
  if (await add.isVisible()) await add.click();
  else if (await unfold.isVisible()) await unfold.click();
}

/** A shot of the whole page, for a person to look at. */
const shot = (page: Page, info: TestInfo, name: string) =>
  // The editor fits the flow to the screen shortly after loading it.
  page.waitForTimeout(1000).then(() => page.screenshot({ path: info.outputPath(`editor-${name}.png`) }));

test("a workflow is created, drawn, saved and found again after a reload", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  // Other files' news pops up over the editor's buttons; dismissed as a user would.
  await page.addLocatorHandler(
    page.locator(".ms-toast").first(),
    (toast) => toast.getByRole("button", { name: /^Dismiss / }).click(),
    // Another one may be under it.
    { noWaitAfter: true },
  );
  const name = unique("flow");
  const role = unique("e2erole");
  const created = await page.request.post("/api/roles", {
    data: { id: role, name: role, description: "Tastes things", prompt: "You taste things." },
  });
  expect(created.status()).toBe(201);

  await page.goto("/admin/workflows");
  await shot(page, info, "list");
  await page.getByRole("button", { name: "New workflow" }).click();
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(page).toHaveURL(new RegExp(`/admin/workflows/${name}$`));

  let frame = await editor(page);
  const nodes = () => frame.locator(".react-flow__node");
  await expect(nodes()).toHaveCount(2);
  const save = frame.locator('[data-tour="save-button"]');
  await expect(save).toBeInViewport();
  await shot(page, info, "opened");
  // What needs VS Code is gone.
  await expect(frame.locator('[aria-label="Generate a workflow tour"]')).toBeHidden();
  await expect(frame.locator('[data-tour="export-button"]')).toBeHidden();

  // On a phone the steps are a list, the palette opens from it and folds once a step is picked.
  const phone = info.project.name === "phone";
  const steps = frame.getByRole("region", { name: "Steps" });
  if (phone) {
    await expect(steps.getByRole("button")).toHaveText(["Start", "End"]);
    await shot(page, info, "steps");
  }
  await unfoldPalette(frame);
  await frame.locator('[data-tour="add-prompt-button"]').click();
  await expect(nodes()).toHaveCount(3);
  // The new step's text is typed in its properties, with no dead "Edit in VS Code" beside it.
  await expect(frame.locator("#prompt-textarea")).toBeEditable();
  await expect(frame.locator('button[title*="VSCode"]').first()).toBeHidden();
  await shot(page, info, "properties");
  // The properties panel covers the palette on a narrow screen.
  await frame.getByRole("button", { name: "Close", exact: true }).click();

  // One of the user's roles as a step.
  if (phone) await unfoldPalette(frame);
  await frame.locator('[data-tour="add-subagent-button"]').click();
  await frame.getByRole("button", { name: /^User \(/ }).click();
  await shot(page, info, "roles");
  await frame.getByText(role, { exact: true }).click();
  await frame.getByRole("button", { name: "Add to Workflow" }).click();
  await frame
    .getByRole("dialog")
    .last()
    .getByRole("button", { name: /^(Create|Save)$/ })
    .click();
  await expect(nodes()).toHaveCount(4);
  await frame.getByRole("button", { name: "Close", exact: true }).click();
  if (phone) {
    // Each step has its line, which opens its properties.
    await expect(steps.getByRole("button")).toHaveCount(4);
    await shot(page, info, "steps-drawn");
    await steps.getByRole("button", { name: /^Prompt/ }).click();
    await expect(frame.locator("#prompt-textarea")).toBeEditable();
    await shot(page, info, "steps-properties");
    await frame.getByRole("button", { name: "Close", exact: true }).click();
    await frame.getByRole("button", { name: "Diagram" }).click();
  }
  await frame.locator(".react-flow__controls-fitview").click();
  await shot(page, info, "drawn");

  await save.click();
  const stored = async () => (await (await page.request.get(`/api/flows/${name}`)).json()).definition;
  await expect.poll(async () => (await stored()).nodes.length).toBe(4);
  const { prompt } = await (await page.request.get(`/api/flows/${name}/prompt`)).json();
  expect(prompt).toContain(`subagent_type \`${role}\``);

  await page.reload();
  frame = await editor(page);
  await expect(nodes()).toHaveCount(4);
  await expect(frame.locator('[data-tour="save-button"]')).toBeInViewport();
  await shot(page, info, "reloaded");

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  expect(unexpected(errors)).toEqual([]);
});

test("a space's Workflows tab runs, schedules and edits workflows without losing changes", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const name = unique("flow");
  const created = await page.request.post("/api/spaces", { data: { name: unique("kitchen") } });
  expect(created.status()).toBe(201);
  const space = (await created.json()).id;

  // Old links to the tab still open it.
  await page.goto(`/s/${space}/tasks`);
  const tab = page.getByRole("tabpanel", { name: "Workflows" }).first();
  await tab.getByRole("button", { name: "New workflow" }).click();
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("button", { name: "Create" }).click();
  // In the tab itself, not Admin.
  const inPane = new RegExp(`/s/${space}/tasks/${name}$`);
  await expect(page).toHaveURL(inPane);

  const frame = await editor(page);
  const nodes = frame.locator(".react-flow__node");
  await expect(nodes).toHaveCount(2);
  await expect(frame.locator('[data-tour="save-button"]')).toBeInViewport();
  const run = page.getByRole("button", { name: `Run ${name} now` });
  await expect(run).toBeEnabled();
  await shot(page, info, "tab-opened");
  // Once the editor has settled, a change is one.
  await page.waitForTimeout(1500);
  await unfoldPalette(frame);
  await frame.locator('[data-tour="add-prompt-button"]').click();
  await expect(nodes).toHaveCount(3);
  await frame.getByRole("button", { name: "Close", exact: true }).click();
  // Running would use what's saved, so not until it is.
  await expect(run).toBeHidden();
  await expect(page.getByText("Unsaved", { exact: true })).toBeVisible();

  const discard = page.getByRole("dialog", { name: "Save changes?" });
  const back = page.getByRole("button", { name: "Back", exact: true });
  const leaves = [() => back.click(), () => page.goBack().then(() => {})];
  for (const leave of leaves) {
    await leave();
    await expect(discard).toBeVisible();
    await shot(page, info, "unsaved");
    await discard.getByRole("button", { name: "Stay" }).click();
    await expect(page).toHaveURL(inPane);
    await expect(nodes).toHaveCount(3);
  }

  // Another tab keeps the editor, changes and all, without asking.
  await page.getByRole("tab", { name: "Files" }).first().click();
  await expect(page).toHaveURL(new RegExp(`/s/${space}/files`));
  await expect(discard).toBeHidden();
  await page.getByRole("tab", { name: "Workflows" }).first().click();
  await expect(page).toHaveURL(inPane);
  await expect(nodes).toHaveCount(3);

  // Saved elsewhere meanwhile: this save says so and overwrites nothing.
  const flow = await (await page.request.get(`/api/flows/${name}`)).json();
  const elsewhere = await page.request.put(`/api/flows/${name}`, {
    headers: { "if-match": flow.version },
    data: { ...flow.definition, description: "Changed elsewhere" },
  });
  expect(elsewhere.status()).toBe(200);
  await frame.locator('[data-tour="save-button"]').click();
  await expect(page.getByRole("alert").filter({ hasText: "Not saved" })).toContainText("has changed");
  await shot(page, info, "conflict");
  // Said once, by the page.
  await expect(frame.getByText("has changed since")).toBeHidden();
  const stored = async () => (await (await page.request.get(`/api/flows/${name}`)).json()).definition;
  expect((await stored()).nodes.length).toBe(2);
  await page.getByRole("button", { name: "Reload and lose my changes" }).click();
  await editor(page);
  await expect(nodes).toHaveCount(2);
  await page.waitForTimeout(1500);

  // Saved, it can run, and leaving doesn't ask.
  await unfoldPalette(frame);
  await frame.locator('[data-tour="add-prompt-button"]').click();
  await expect(nodes).toHaveCount(3);
  await frame.getByRole("button", { name: "Close", exact: true }).click();
  await frame.locator('[data-tour="save-button"]').click();
  await expect.poll(async () => (await stored()).nodes.length).toBe(3);
  await expect(run).toBeEnabled();
  await page.reload();
  await editor(page);
  await expect(nodes).toHaveCount(3);
  await back.click();
  await expect(page).toHaveURL(new RegExp(`/s/${space}/tasks$`));

  await tab.getByRole("button", { name: `Schedule ${name}` }).click();
  const schedule = page.getByRole("dialog", { name: "New schedule" });
  await expect(schedule.getByRole("textbox", { name: "Name" })).toHaveValue(name);
  await shot(page, info, "schedule");
  await schedule.getByRole("button", { name: "Create" }).click();
  await expect(tab.getByRole("row", { name: `Edit ${name}` })).toBeVisible();
  await shot(page, info, "tab");

  await tab.getByRole("button", { name: `Run ${name} now` }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${space}/chat$`));
  await expect(page.getByText(`Workflow: ${name}`).first()).toBeVisible({ timeout: 30_000 });
  // By name, with the instructions folded away.
  await expect(page.getByRole("heading", { name: "Who runs each sub-agent step" })).toBeHidden();
  await shot(page, info, "run");

  // Discarding goes where Back was going, and leaves no extra step behind it.
  await page.goto(`/s/${space}/tasks`);
  await tab.getByRole("button", { name, exact: true }).click();
  await editor(page);
  await page.waitForTimeout(1500);
  await unfoldPalette(frame);
  await frame.locator('[data-tour="add-prompt-button"]').click();
  await expect(nodes).toHaveCount(4);
  await page.waitForTimeout(1000);
  await back.click();
  await discard.getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${space}/tasks$`));
  await expect(tab.getByRole("button", { name: "New workflow" })).toBeVisible();
  expect((await stored()).nodes.length).toBe(3);

  // A save from the question that fails says so there, with the editor out of sight behind another tab.
  await tab.getByRole("button", { name, exact: true }).click();
  await editor(page);
  await page.waitForTimeout(1500);
  await unfoldPalette(frame);
  await frame.locator('[data-tour="add-prompt-button"]').click();
  await expect(nodes).toHaveCount(4);
  await expect(page.getByText("Unsaved", { exact: true })).toBeVisible();
  await page.route(`**/api/flows/${name}`, (route) =>
    route.request().method() === "GET"
      ? route.fallback()
      : route.fulfill({ status: 500, json: { error: "disk full" } }),
  );
  await page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Chat" }).click();
  await page.getByRole("button", { name: "Admin", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "Save changes?" });
  await ask.getByRole("button", { name: "Save" }).click();
  await expect(ask).toContainText("disk full");
  await ask.getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(/\/admin/);
  await page.unroute(`**/api/flows/${name}`);
  await page.goto(`/s/${space}/tasks`);

  // Saving from the question saves, then goes where Back was going.
  await tab.getByRole("button", { name, exact: true }).click();
  await editor(page);
  await page.waitForTimeout(1500);
  await unfoldPalette(frame);
  await frame.locator('[data-tour="add-prompt-button"]').click();
  await expect(nodes).toHaveCount(4);
  await page.waitForTimeout(1000);
  await back.click();
  await discard.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${space}/tasks$`));
  await expect.poll(async () => (await stored()).nodes.length).toBe(4);

  // Deleting a scheduled workflow says what fails.
  await page.goto("/admin/workflows");
  const row = page.locator(".ms-row", { hasText: name });
  await row.getByRole("button", { name: /More/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("dialog")).toContainText(`The schedule “${name}” in kitchen`);
  await shot(page, info, "delete");
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
  expect(unexpected(errors).filter((e) => !e.includes("412") && !e.includes("500"))).toEqual([]);
});

// 480 is under the pane's least width, so it shows it at its narrowest.
for (const width of [700, 480]) {
  test(`the pane beside the chat holds the editor, ${width}px wide`, async ({ page }, info) => {
    test.skip(info.project.name !== "wide", "no pane beside the chat at this width");
    const name = unique("flow");
    expect((await page.request.post("/api/flows", { data: { name } })).status()).toBe(201);
    const created = await page.request.post("/api/spaces", { data: { name: unique("kitchen") } });
    const space = (await created.json()).id;
    await page.addInitScript((w) => {
      localStorage.setItem("meatspace.sideTab", "tasks");
      localStorage.setItem("meatspace.sideWidth", String(w));
    }, width);
    await page.goto(`/s/${space}/chat`);
    const pane = page.getByRole("region", { name: "Beside the chat" });
    await pane.getByRole("button", { name: "All workflows" }).click();
    await pane.getByRole("button", { name, exact: true }).click();
    const frame = await editor(page);
    const nodes = frame.locator(".react-flow__node");
    await expect(page).toHaveURL(new RegExp(`/s/${space}/chat$`));
    await expect(page.getByRole("textbox", { name: /Message/ })).toBeVisible();
    await expect(frame.locator('[data-tour="save-button"]')).toBeInViewport();
    await shot(page, info, `beside-${width}`);
    await page.waitForTimeout(1500);
    await unfoldPalette(frame);
    await frame.locator('[data-tour="add-prompt-button"]').click();
    await expect(nodes).toHaveCount(3);
    await shot(page, info, `beside-${width}-properties`);
    await page.waitForTimeout(500);

    // The main pane's other tabs hide the pane, and keep its editor.
    const main = page.getByRole("tablist", { name: "Space", exact: true });
    await main.getByRole("tab", { name: "Files" }).click();
    await expect(pane).toBeHidden();
    await main.getByRole("tab", { name: "Chat" }).click();
    await expect(nodes).toHaveCount(3);

    const discard = page.getByRole("dialog", { name: "Save changes?" });
    await pane.getByRole("button", { name: "Back", exact: true }).click();
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Stay" }).click();
    const other = unique("pantry");
    expect((await page.request.post("/api/spaces", { data: { name: other } })).status()).toBe(201);
    const picker = page.getByRole("combobox", { name: "Space in the pane" });
    await picker.fill(other);
    await expect(page.getByRole("option", { name: other })).toBeVisible();
    await picker.press("Enter");
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Stay" }).click();
    await expect(nodes).toHaveCount(3);
    await pane.getByRole("button", { name: "Back", exact: true }).click();
    await discard.getByRole("button", { name: "Discard changes" }).click();
    await expect(pane.getByRole("button", { name, exact: true })).toBeVisible();
  });
}

test("with two editors unsaved, one discarded and one kept loses nothing unasked", async ({ page }, info) => {
  test.skip(info.project.name !== "wide", "no pane beside the chat at this width");
  const names = [unique("main"), unique("beside")] as const;
  for (const name of names) expect((await page.request.post("/api/flows", { data: { name } })).status()).toBe(201);
  const created = await page.request.post("/api/spaces", { data: { name: unique("kitchen") } });
  const space = (await created.json()).id;
  await page.addInitScript(() => localStorage.setItem("meatspace.sideTab", "tasks"));
  await page.goto(`/s/${space}/tasks/${names[0]}`);

  const change = async (scope: Page | Locator) => {
    const frame = scope.locator('iframe[title="Workflow editor"]').filter({ visible: true }).contentFrame();
    const nodes = frame.locator(".react-flow__node");
    await expect(nodes).toHaveCount(2, { timeout: 30_000 });
    await page.waitForTimeout(1500);
    await unfoldPalette(frame);
    await frame.locator('[data-tour="add-prompt-button"]').click();
    await expect(nodes).toHaveCount(3);
    await page.waitForTimeout(1000);
  };
  await change(page);
  await page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Chat" }).click();
  const pane = page.getByRole("region", { name: "Beside the chat" });
  await pane.getByRole("button", { name: "All workflows" }).click();
  await pane.getByRole("button", { name: names[1], exact: true }).click();
  await change(pane);

  const discard = page.getByRole("dialog", { name: "Save changes?" });
  await page.getByRole("button", { name: "Admin", exact: true }).click();
  await discard.getByRole("button", { name: "Discard changes" }).click();
  // The other editor's turn.
  await discard.getByRole("button", { name: "Stay" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${space}/chat$`));
  await page.getByRole("button", { name: "Admin", exact: true }).click();
  await expect(discard).toBeVisible();
});

// The tab as it's used, start to finish: in the space's tab at every width, and beside the chat where there's room.
for (const where of ["tab", "beside"] as const) {
  test(`workflows are made, renamed, copied, scheduled and deleted ${where === "tab" ? "in the tab" : "beside the chat"}`, async ({
    page,
  }, info) => {
    test.skip(where === "beside" && info.project.name !== "wide", "no pane beside the chat at this width");
    // Twenty steps, each with a screenshot.
    test.setTimeout(150_000);
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    const step = (name: string) => shot(page, info, `${where}-${name}`);
    const spaceName = unique("kitchen");
    const space = (await (await page.request.post("/api/spaces", { data: { name: spaceName } })).json()).id;
    const tab =
      where === "tab"
        ? page.getByRole("tabpanel", { name: "Workflows" }).first()
        : page.getByRole("region", { name: "Beside the chat" });
    const dialog = page.getByRole("dialog");
    const name = unique("soup");
    const renamed = unique("broth");
    const copy = `${renamed}-copy`;
    const row = (of: string) =>
      tab.locator(".ms-row").filter({ has: page.getByRole("button", { name: of, exact: true }) });
    const pick = async (item: string) => page.getByRole("menuitem", { name: item, exact: true }).click();
    const nameIt = async (to: string, action: string) => {
      await dialog.getByRole("textbox", { name: "Name" }).fill(to);
      await dialog.getByRole("button", { name: action }).click();
      await expect(dialog).toBeHidden();
    };
    const title = (of: string) => tab.getByRole("heading", { name: of, exact: true });
    const editorMenu = () => tab.getByRole("button", { name: "Workflow actions" }).click();
    const back = () => tab.getByRole("button", { name: "Back", exact: true }).click();

    // None yet: the server is shared by every test, so the list is made empty.
    await page.route("**/api/flows", (route) =>
      route.request().method() === "GET" ? route.fulfill({ json: [] }) : route.continue(),
    );
    // Not in the editor's frame, which has no storage.
    if (where === "beside")
      await page.addInitScript(() => window === window.top && localStorage.setItem("meatspace.sideTab", "tasks"));
    await page.goto(where === "tab" ? `/s/${space}/tasks` : `/s/${space}/chat`);
    await expect(tab.getByText("No workflows yet")).toBeVisible();
    if (where === "tab") {
      // On a phone the strip of tabs has scrolled to it.
      await expect(page.getByRole("tab", { name: "Workflows" })).toBeInViewport({ ratio: 1 });
    }
    await step("01-none");
    await page.unroute("**/api/flows");

    await tab.getByRole("button", { name: "New workflow" }).click();
    await nameIt(name, "Create");
    await expect(title(name)).toBeVisible();
    await editor(page);
    await step("02-made");

    await editorMenu();
    await step("03-editor-menu");
    await pick("Rename");
    await nameIt(renamed, "Rename");
    await expect(title(renamed)).toBeVisible();
    await editor(page);
    await step("04-renamed");

    await editorMenu();
    await pick("Duplicate");
    await nameIt(copy, "Create");
    await expect(title(copy)).toBeVisible();
    await editor(page);
    await step("05-copied");

    await editorMenu();
    await pick("Delete");
    await expect(dialog).toContainText("every space");
    await step("06-delete");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    // Back to the list, without it.
    await expect(row(renamed)).toBeVisible();
    await expect(row(copy)).toHaveCount(0);
    await step("07-one-deleted");

    await row(renamed).getByRole("button", { name: "More" }).click();
    await step("08-row-menu");
    await pick("Duplicate");
    await nameIt(copy, "Create");
    await expect(title(copy)).toBeVisible();
    await back();
    await expect(row(copy)).toBeVisible();
    await row(copy).getByRole("button", { name: "More" }).click();
    await pick("Delete");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(row(copy)).toHaveCount(0);

    await tab.getByRole("button", { name: `Schedule ${renamed}` }).click();
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(tab.getByRole("status").filter({ hasText: "Scheduled" })).toContainText("next run");
    const schedule = tab.getByRole("row", { name: `Edit ${renamed}` });
    await expect(schedule).toBeVisible();
    await step("09-scheduled");

    const scheduleMenu = () => tab.getByRole("button", { name: `More for ${renamed}` }).click();
    await scheduleMenu();
    await step("10-schedule-menu");
    await pick("Turn off");
    // The row's menu says "Turn off" too, so what's read is under the name.
    const notes = schedule.locator(".ms-task-notes");
    await expect(notes).toContainText("off");
    await step("11-off");
    await scheduleMenu();
    await pick("Turn on");
    await expect(notes).not.toContainText("off");
    await expect(notes).toContainText("next");

    // The schedule keeps its name, and says which workflow it now runs.
    const last = unique("stock");
    await row(renamed).getByRole("button", { name: "More" }).click();
    await pick("Rename");
    await nameIt(last, "Rename");
    await expect(schedule).toContainText(`runs ${last}`);
    await step("12-runs");

    // Scheduling from the editor says so there.
    await row(last).getByRole("button", { name: last, exact: true }).click();
    await editor(page);
    await tab.getByRole("button", { name: `Schedule ${last}` }).click();
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(tab.getByRole("status").filter({ hasText: "Scheduled" })).toBeVisible();
    await step("13-editor-scheduled");

    // Changed and deleted elsewhere while open.
    const at = async () =>
      (await (await page.request.get("/api/flows")).json()).find((f: { name: string }) => f.name.startsWith(last));
    const moved = `${last}-2`;
    const before = await at();
    await page.request.patch(`/api/flows/${before.id}`, {
      headers: { "if-match": before.version },
      data: { name: moved },
    });
    await expect(title(moved)).toBeVisible({ timeout: 10_000 });
    await editor(page);
    await step("14-renamed-elsewhere");
    const now = await at();
    await page.request.delete(`/api/flows/${now.id}`, { headers: { "if-match": now.version } });
    await expect(tab.getByText("This workflow was deleted.")).toBeVisible({ timeout: 10_000 });
    await step("15-deleted-elsewhere");
    await tab.locator(".ms-state").getByRole("button", { name: "Back" }).click();
    await expect(tab.getByRole("row").filter({ hasText: "workflow deleted" })).toHaveCount(2);
    await step("16-orphaned-schedules");

    await tab.getByRole("button", { name: `More for ${last}` }).click();
    await pick("Delete");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(tab.getByRole("row", { name: `Edit ${last}` })).toHaveCount(0);

    // Many, and a long name: none of them used here, so from all of them.
    await tab.getByRole("button", { name: "All workflows" }).click();
    const long = `${unique("a-very-long-workflow-name-for-the-weekend")}-dinner`;
    for (const n of [long, ...Array.from({ length: 12 }, (_, i) => unique(`dish-${i}`))])
      expect((await page.request.post("/api/flows", { data: { name: n } })).status()).toBe(201);
    await expect(row(long)).toBeVisible({ timeout: 10_000 });
    await step("17-many");
    await row(long).getByRole("button", { name: long, exact: true }).click();
    await editor(page);
    await step("18-long-name");

    // Coming back to it later.
    if (where === "tab") {
      await page.reload();
      await expect(title(long)).toBeVisible();
      await editor(page);
      // On a phone the strip of tabs has scrolled to it.
      await expect(page.getByRole("tab", { name: "Workflows" })).toBeInViewport({ ratio: 1 });
    }

    // Changes that can't be saved any more.
    const frame = await editor(page);
    await page.waitForTimeout(1500);
    await unfoldPalette(frame);
    await frame.locator('[data-tour="add-prompt-button"]').click();
    await frame.getByRole("button", { name: "Close", exact: true }).click();
    await expect(tab.getByText("Unsaved", { exact: true })).toBeVisible();
    await expect(tab.getByRole("button", { name: "Workflow actions" })).toBeDisabled();
    await step("19-unsaved");
    const open = (await (await page.request.get("/api/flows")).json()).find((f: { name: string }) => f.name === long);
    await page.request.delete(`/api/flows/${open.id}`, { headers: { "if-match": open.version } });
    await expect(tab.getByRole("alert")).toContainText("was deleted", { timeout: 10_000 });
    await expect(frame.locator('[data-tour="save-button"]')).toBeDisabled();
    await step("20-unsaved-deleted");
    await back();
    await dialog.getByRole("button", { name: "Discard changes" }).click();
    await expect(tab.getByRole("button", { name: "New workflow" })).toBeVisible();
    expect(unexpected(errors)).toEqual([]);
  });
}

// 850px is about the unfolded phone the list was reported from.
for (const width of [undefined, 850]) {
  test(`a space lists the workflows it uses, with all of them a step away${width ? `, ${width}px wide` : ""}`, async ({
    page,
  }, info) => {
    test.skip(!!width && info.project.name !== "tablet", "one extra width is enough");
    if (width) await page.setViewportSize({ width, height: 900 });
    const step = (name: string) => shot(page, info, `used-${width ?? "own"}-${name}`);
    const used = unique("soup");
    const other = unique("broth");
    for (const name of [used, other]) {
      expect((await page.request.post("/api/flows", { data: { name } })).status()).toBe(201);
    }
    const flow = await (await page.request.get(`/api/flows/${other}`)).json();
    await page.request.patch(`/api/flows/${other}`, {
      headers: { "if-match": flow.version },
      data: { autoStart: false },
    });
    const space = (await (await page.request.post("/api/spaces", { data: { name: unique("kitchen") } })).json()).id;
    const tab = page.getByRole("tabpanel", { name: "Workflows" }).first();
    const list = tab.getByRole("region", { name: "Run a workflow" });
    const row = (of: string) =>
      list.locator(".ms-row").filter({ has: page.getByRole("button", { name: of, exact: true }) });
    const all = list.getByRole("button", { name: "All workflows" });
    const heading = list.getByRole("heading", { name: "All workflows" });

    await page.goto(`/s/${space}/tasks`);
    await expect(list.getByText("doesn't use any workflows yet")).toBeVisible();
    await expect(row(used)).toHaveCount(0);
    await step("01-none");

    await all.click();
    await expect(heading).toBeVisible();
    await expect(row(used)).toBeVisible();
    // The mark after a name stands apart from it.
    await expect(row(other).getByText("Only you start it", { exact: true })).toBeVisible();
    const text = await row(other)
      .locator(".ms-row-text")
      .evaluate((e) => parseFloat(getComputedStyle(e).paddingRight));
    expect(text).toBeGreaterThan(0);
    await step("02-all");
    // The browser's or phone's own Back, then the page's.
    await page.goBack();
    await expect(heading).toBeHidden();
    await expect(page).toHaveURL(new RegExp(`/s/${space}/tasks$`));
    await all.click();
    await list.getByRole("button", { name: "Back", exact: true }).click();
    await expect(heading).toBeHidden();

    // An editor opened from all of them goes back there, then to the space's list.
    await all.click();
    await row(used).getByRole("button", { name: used, exact: true }).click();
    await editor(page);
    await tab.getByRole("button", { name: "Back", exact: true }).click();
    await expect(heading).toBeVisible();
    await page.goBack();
    await expect(heading).toBeHidden();
    await expect(row(used)).toHaveCount(0);

    // Scheduling one puts it on the space's list.
    await all.click();
    await list.getByRole("button", { name: `Schedule ${used}` }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
    await page.goBack();
    await expect(row(used)).toBeVisible();
    await expect(row(other)).toHaveCount(0);
    await row(used).getByRole("button", { name: "More" }).click();
    await expect(page.getByRole("menuitem", { name: "Remove from this space" })).toBeHidden();
    await page.keyboard.press("Escape");

    // So does running one, which can be taken off again.
    await all.click();
    await list.getByRole("button", { name: `Run ${other} now` }).click();
    await expect(page).toHaveURL(new RegExp(`/s/${space}/chat$`));
    await page.goto(`/s/${space}/tasks`);
    await expect(row(other)).toBeVisible();
    await step("03-used");
    await row(other).getByRole("button", { name: "More" }).click();
    await step("04-menu");
    await page.getByRole("menuitem", { name: "Remove from this space" }).click();
    await expect(row(other)).toHaveCount(0);
    await expect(row(used)).toBeVisible();
  });
}
