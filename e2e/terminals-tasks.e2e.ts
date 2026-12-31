import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST, withHc } from "../playwright.config";

// The Terminals tab (139), the tasks table in Admin › Schedules and a space's Tasks tab (140), and
// the task dialog (141).

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function newSpace(page: Page, name: string, settings?: object) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(settings && { settings }) } });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { id: string; settings: { folder?: { path?: string } } };
}

type ApiTerminal = { id: string; name: string; cwd: string };
const terminalsOf = async (page: Page, space: string) =>
  (await (await page.request.get(`/api/terminals?space=${space}`)).json()) as ApiTerminal[];

const strip = (page: Page) => page.getByRole("tablist", { name: "Terminals" });
/** Waits for the open terminal's screen to show `text`, which may wrap on a narrow one. */
const shows = (page: Page, text: string) =>
  expect
    .poll(async () => (await page.getByTestId("terminal-text").textContent())?.replace(/\s/g, ""))
    .toContain(text.replace(/\s/g, ""));

/** Types a line into the open terminal, once it's connected. */
async function run(page: Page, line: string) {
  await expect(page.getByTestId("terminal-view")).toHaveAttribute("data-state", "live");
  await page.getByTestId("terminal").click();
  await page.keyboard.type(line);
  await page.keyboard.press("Enter");
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

test.describe("terminals", () => {
  // They need herdr-core, which GitHub Actions doesn't have.
  test.skip(!withHc);

  test("a terminal starts in the space's folder, is renamed, and a second starts elsewhere; closing one ends it", async ({
    page,
  }) => {
    const space = await newSpace(page, unique("Shells"));
    await page.goto(`/s/${space.id}/terminals`);
    await expect(page.getByText("No terminals")).toBeVisible();

    await page.getByRole("button", { name: "New terminal" }).click();
    // No dialog: it opens at once.
    await expect(strip(page).getByRole("tab", { selected: true })).toBeVisible();

    const [first] = await terminalsOf(page, space.id);
    if (!first) throw new Error("no terminal");
    await expect(page).toHaveURL(new RegExp(`/s/${space.id}/terminals/${encodeURIComponent(first.id)}$`));
    // The space's Auto folder, made for it.
    expect(first.cwd).toMatch(/\/shells-[0-9a-z]+-[0-9a-f]{4}$/);
    await run(page, "pwd");
    await shows(page, first.cwd);

    await strip(page).getByRole("button", { name: "Rename" }).click();
    const rename = page.getByRole("dialog", { name: "Rename terminal" });
    await rename.getByLabel("Name").fill("Dev server");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(strip(page).getByRole("tab", { name: "Dev server" })).toBeVisible();

    // A second, in a folder picked in the browser.
    const other = mkdtempSync(join(tmpdir(), "meatspace-e2e-term-"));
    const res = await page.request.post("/api/terminals", { data: { spaceId: space.id, name: "tests", cwd: other } });
    expect(res.ok(), await res.text()).toBe(true);
    await strip(page).getByRole("tab", { name: "tests" }).click({ timeout: 10_000 });
    await run(page, "pwd");
    await shows(page, other);

    await strip(page).getByRole("tab", { name: "Dev server" }).click();
    await strip(page).getByRole("button", { name: "Close" }).click();
    await expect(strip(page).getByRole("tab")).toHaveCount(1);
    await expect(strip(page).getByRole("tab", { name: "tests", selected: true })).toBeVisible();
    expect((await terminalsOf(page, space.id)).map((t) => t.name)).toEqual(["tests"]);
    expect((await page.request.get(`/api/terminals/${encodeURIComponent(first.id)}`)).status()).toBe(404);
  });

  test("a space on another host gets its shell there, in its folder", async ({ page }) => {
    const folder = mkdtempSync(join(tmpdir(), "meatspace-e2e-remote-"));
    const space = await newSpace(page, unique("Remote"), {
      host: FAKE_HOST,
      folder: { kind: "existing", path: folder },
    });
    await page.goto(`/s/${space.id}/terminals`);
    await page.getByRole("button", { name: "New terminal" }).click();
    await expect(strip(page).getByRole("tab", { selected: true })).toBeVisible();
    await run(page, "pwd");
    await shows(page, folder);
  });

  test("a URL naming a terminal that's gone shows the space's first", async ({ page }) => {
    const space = await newSpace(page, unique("Gone"));
    await page.request.post("/api/terminals", { data: { spaceId: space.id, name: "kept", cwd: tmpdir() } });
    await page.goto(`/s/${space.id}/terminals/t99999`);
    await expect(strip(page).getByRole("tab", { name: "kept", selected: true })).toBeVisible();
    await expect(page).not.toHaveURL(/t99999/);
  });
});

async function newTask(page: Page, data: object) {
  const res = await page.request.post("/api/tasks", { data });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { id: string; name: string };
}

const table = (page: Page) => page.locator(".ms-tasks .ms-table");

test("All tasks lists every task, a space's Tasks tab its own; Run now and Last run", async ({ page }) => {
  const [a, b] = [await newSpace(page, unique("Alpha")), await newSpace(page, unique("Beta"))];
  const tag = unique("job");
  const cmd = await newTask(page, {
    name: `${tag} echo`,
    spaceId: a.id,
    schedule: "0 9 * * *",
    action: { kind: "process", command: "sleep 1; echo meat42stick" },
  });
  await newTask(page, {
    name: `${tag} other`,
    spaceId: a.id,
    schedule: "0 10 * * 1",
    action: { kind: "process", command: "true" },
    showInWhatsNew: false,
  });
  await newTask(page, {
    name: `${tag} beta`,
    spaceId: b.id,
    schedule: "*/15 * * * *",
    action: { kind: "process", command: "true" },
  });

  await page.goto("/admin/tasks");
  await expect(table(page).getByRole("row", { name: new RegExp(tag) })).toHaveCount(3);

  await page.goto(`/s/${a.id}/tasks`);
  const rows = table(page).getByRole("row", { name: new RegExp(tag) });
  await expect(rows).toHaveCount(2);
  const row = table(page).getByRole("row", { name: `Edit ${cmd.name}` });
  await expect(row.getByRole("img", { name: "Shows in What's new" })).toBeVisible();
  await expect(
    table(page)
      .getByRole("row", { name: `Edit ${tag} other` })
      .getByRole("img"),
  ).toHaveCount(0);

  await row.getByRole("button", { name: "Run now" }).click();
  await expect(row.getByRole("button", { name: /running/ })).toBeVisible();
  await expect(row.getByRole("button", { name: /^ok/ })).toBeVisible({ timeout: 15_000 });

  await row.getByRole("button", { name: /^ok/ }).click();
  const dialog = page.getByRole("dialog", { name: cmd.name });
  const runs = dialog.getByRole("region", { name: "Runs" });
  await expect(runs.getByText("meat42stick")).toBeVisible();
});

test("the task dialog: a new prompt task, edits saved as you type, a command's result to another space, disabled", async ({
  page,
}) => {
  const fake = { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } };
  const [spaceName, inboxName] = [unique("Agent"), unique("Inbox")];
  const space = await newSpace(page, spaceName, fake);
  const inbox = await newSpace(page, inboxName, fake);
  await page.goto(`/s/${space.id}/tasks`);
  await page.getByRole("button", { name: "New schedule" }).click();
  const dialog = page.getByRole("dialog", { name: "New schedule" });
  const name = unique("Nightly");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("textbox", { name: "Prompt" }).fill("triage new issues");
  await expect(dialog.getByRole("combobox", { name: "Space" })).toHaveText(spaceName);
  await expect(dialog.getByRole("switch", { name: "Show in What's new" })).toBeChecked();
  await dialog.getByRole("textbox", { name: "Schedule" }).fill("not cron");
  await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Schedule" }).fill("0 7 1 * *");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  const row = table(page).getByRole("row", { name: `Edit ${name}` });
  await expect(row).toContainText("Monthly on the 1st at 7:00");

  // A command, with its result to the other space, saved as it's edited.
  await row.click();
  const edit = page.getByRole("dialog", { name });
  await edit.getByRole("radio", { name: "Command" }).check();
  await edit.getByRole("textbox", { name: "Command" }).fill("echo meat42stick");
  await edit.getByRole("combobox", { name: "Send the result to" }).click();
  await page.getByRole("treeitem", { name: inboxName }).click();
  await expect(edit.getByText("Saved")).toBeVisible();
  await edit.getByRole("button", { name: "Close" }).click();

  const [task] = (await (await page.request.get(`/api/tasks?space=${space.id}`)).json()) as {
    id: string;
    action: { kind: string; command?: string };
    output?: { spaceId: string };
    enabled: boolean;
  }[];
  expect(task).toMatchObject({
    action: { kind: "process", command: "echo meat42stick" },
    output: { spaceId: inbox.id },
  });

  // Disabled, it can't be run.
  await row.click();
  await edit.getByRole("switch", { name: "On", exact: true }).click();
  await expect(edit.getByText("Saved")).toBeVisible();
  await edit.getByRole("button", { name: "Close" }).click();
  await expect(row).toContainText("off");
  await expect(row.getByRole("button", { name: "Run now" })).toBeDisabled();
});

test("a heartbeat: the simple form makes a prompt schedule, reads in words, and edits in the same form", async ({
  page,
}) => {
  const fake = { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } };
  const space = await newSpace(page, unique("Beat"), fake);
  const listed = async () =>
    (await (await page.request.get(`/api/tasks?space=${space.id}`)).json()) as {
      id: string;
      schedule: string;
      action: { kind: string; text: string };
    }[];
  await page.goto(`/s/${space.id}/tasks`);
  await page.getByText("New heartbeat", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New heartbeat" });
  await dialog.getByLabel("Time").fill("08:30");
  await expect(dialog.getByRole("button", { name: "Create" })).toBeDisabled();
  await dialog.getByRole("textbox", { name: "Prompt" }).fill("check in on the build");
  await dialog.getByRole("radio", { name: "Weekly" }).check();
  await dialog.getByRole("checkbox", { name: "Sat" }).uncheck();
  await dialog.getByRole("checkbox", { name: "Sun" }).uncheck();
  await dialog.getByRole("checkbox", { name: "Fri" }).uncheck();
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  const row = table(page).getByRole("row", { name: "Edit Heartbeat" });
  await expect(row).toContainText("Every Mon, Tue, Wed, Thu at 8:30");
  const [made] = await listed();
  expect(made?.schedule).toBe("30 8 * * 1,2,3,4");
  expect(made?.action).toEqual({ kind: "prompt", text: "check in on the build" });

  // Edited in the same form, saved as you go; Daily is every day.
  await row.click();
  const edit = page.getByRole("dialog", { name: "Heartbeat" });
  await expect(edit.getByRole("radio", { name: "Weekly" })).toBeChecked();
  await edit.getByRole("radio", { name: "Daily" }).check();
  await edit.getByLabel("Time").fill("18:00");
  await expect(edit.getByText("Saved")).toBeVisible();
  await edit.getByRole("button", { name: "Close" }).click();
  await expect(row).toContainText("Every day at 18:00");
  expect((await listed())[0]?.schedule).toBe("0 18 * * *");

  // Any other cron opens the full form.
  await newTask(page, {
    name: "Quarter",
    spaceId: space.id,
    schedule: "*/15 * * * *",
    action: { kind: "prompt", text: "ping" },
  });
  await table(page).getByRole("row", { name: "Edit Quarter" }).click();
  await expect(page.getByRole("textbox", { name: "Schedule" })).toHaveValue("*/15 * * * *");
});

test("a prompt's run shows the agent's reply as Markdown", async ({ page }) => {
  const space = await newSpace(page, unique("Reply"), {
    host: FAKE_HOST,
    folder: { kind: "existing", path: FAKE_FOLDER },
  });
  const task = await newTask(page, {
    name: unique("Report"),
    spaceId: space.id,
    schedule: "0 9 * * *",
    action: { kind: "prompt", text: "**Two** are done" },
  });
  await page.goto(`/s/${space.id}/tasks`);
  const row = table(page).getByRole("row", { name: `Edit ${task.name}` });
  await row.getByRole("button", { name: "Run now" }).click();
  await row.getByRole("button", { name: /^ok/ }).click({ timeout: 15_000 });
  const runs = page.getByRole("dialog", { name: task.name }).getByRole("region", { name: "Runs" });
  await expect(runs.locator("strong").filter({ hasText: "Two" })).toBeVisible();
});
