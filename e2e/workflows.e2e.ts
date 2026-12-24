import { expect, type FrameLocator, type Locator, type Page, type TestInfo, test } from "@playwright/test";

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** The editor's frame, once it has loaded the workflow; errors in it are collected in `errors`. */
async function editor(page: Page) {
  const frame = page.frameLocator('iframe[title="Workflow editor"]');
  await expect(frame.locator(".react-flow__node").first()).toBeVisible({ timeout: 30_000 });
  return frame;
}

/** Opens the palette, which starts folded away in a narrow frame. */
async function unfoldPalette(frame: FrameLocator) {
  const unfold = frame.locator("button:has(svg.lucide-panel-left-open)");
  if (await unfold.isVisible()) await unfold.click();
}

/** A shot of the whole page, for a person to look at. */
const shot = (page: Page, info: TestInfo, name: string) =>
  // The editor fits the flow to the screen shortly after loading it.
  page.waitForTimeout(1000).then(() => page.screenshot({ path: info.outputPath(`editor-${name}.png`) }));

test("a workflow is created, drawn, saved and found again after a reload", async ({ page }, info) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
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

  // On a phone the palette starts folded away.
  const unfold = frame.locator("button:has(svg.lucide-panel-left-open)");
  const fold = frame.locator("button:has(svg.lucide-panel-left-close)");
  const phone = info.project.name === "phone";
  if (phone) await unfold.click();
  await frame.locator('[data-tour="add-prompt-button"]').click();
  await expect(nodes()).toHaveCount(3);
  // The new step's text is typed in its properties, with no dead "Edit in VS Code" beside it.
  await expect(frame.locator("#prompt-textarea")).toBeEditable();
  await expect(frame.locator('button[title*="VSCode"]').first()).toBeHidden();
  await shot(page, info, "properties");
  // The properties panel covers the palette on a narrow screen.
  await frame.getByRole("button", { name: "Close", exact: true }).click();

  // One of the user's roles as a step.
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
  if (phone) await fold.click();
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
  expect(errors).toEqual([]);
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
  await expect(run).toBeDisabled();
  await expect(page.getByText("Save to run")).toBeVisible();

  const discard = page.getByRole("dialog", { name: "Discard changes?" });
  const back = page.getByRole("button", { name: "Back", exact: true });
  const closeSpace = page.getByRole("navigation", { name: "Open spaces" }).getByRole("button", { name: /^Close / });
  const leaves = [() => back.click(), () => page.goBack().then(() => {})];
  if (await closeSpace.first().isVisible()) leaves.push(() => closeSpace.last().click());
  for (const leave of leaves) {
    await leave();
    await expect(discard).toBeVisible();
    await shot(page, info, "unsaved");
    await discard.getByRole("button", { name: "Cancel" }).click();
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

  // Deleting a scheduled workflow says what fails.
  await page.goto("/admin/workflows");
  const row = page.locator(".ms-row", { hasText: name });
  await row.getByRole("button", { name: /More/ }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(page.getByRole("dialog")).toContainText(`“${name}” will fail`);
  await shot(page, info, "delete");
  await page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click();
  await expect(row).toHaveCount(0);
  expect(errors.filter((e) => !e.includes("412"))).toEqual([]);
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
    await pane.getByRole("button", { name, exact: true }).click();
    const frame = await editor(page);
    const nodes = frame.locator(".react-flow__node");
    await expect(page).toHaveURL(new RegExp(`/s/${space}/chat$`));
    await expect(page.getByRole("textbox", { name: /Message/ })).toBeVisible();
    await expect(frame.locator('[data-tour="save-button"]')).toBeInViewport();
    await shot(page, info, `beside-${width}`);
    // The palette starts folded away when there's little room.
    const unfold = frame.locator("button:has(svg.lucide-panel-left-open)");
    if (await unfold.isVisible()) await unfold.click();
    await page.waitForTimeout(1500);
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

    const discard = page.getByRole("dialog", { name: "Discard changes?" });
    await pane.getByRole("button", { name: "Back", exact: true }).click();
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Cancel" }).click();
    const other = unique("pantry");
    expect((await page.request.post("/api/spaces", { data: { name: other } })).status()).toBe(201);
    const picker = page.getByRole("combobox", { name: "Space in the pane" });
    await picker.fill(other);
    await expect(page.getByRole("option", { name: other })).toBeVisible();
    await picker.press("Enter");
    await expect(discard).toBeVisible();
    await discard.getByRole("button", { name: "Cancel" }).click();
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
    const unfold = frame.locator("button:has(svg.lucide-panel-left-open)");
    await page.waitForTimeout(1500);
    if (await unfold.isVisible()) await unfold.click();
    await frame.locator('[data-tour="add-prompt-button"]').click();
    await expect(nodes).toHaveCount(3);
    await page.waitForTimeout(1000);
  };
  await change(page);
  await page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Chat" }).click();
  const pane = page.getByRole("region", { name: "Beside the chat" });
  await pane.getByRole("button", { name: names[1], exact: true }).click();
  await change(pane);

  const discard = page.getByRole("dialog", { name: "Discard changes?" });
  await page.getByRole("button", { name: "Admin", exact: true }).click();
  await discard.getByRole("button", { name: "Discard changes" }).click();
  // The other editor's turn.
  await discard.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${space}/chat$`));
  await page.getByRole("button", { name: "Admin", exact: true }).click();
  await expect(discard).toBeVisible();
});
