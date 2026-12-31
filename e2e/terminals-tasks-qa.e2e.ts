import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_HOST, hcEnv, projectsFixture, withHc } from "../playwright.config";

// QA for tasks 139 (Terminals tab), 140 (tasks table) and 141 (task dialog). The fake host runs its
// commands through the prefix `env`, so a terminal in a space there takes the remote-host path.
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the fake host and herdr-core of the server playwright.config.ts starts",
);

// Screenshots for QA to look at, kept out of test-results (which each run clears).
const SHOTS = process.env.QA_SHOTS ?? "test-results";
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(SHOTS, `${test.info().project.name}-${name}.png`) });
const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 700;

type ApiSpace = { id: string; name: string; settings: { folder?: { path?: string } } };
async function newSpace(page: Page, name: string, settings?: object) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(settings && { settings }) } });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as ApiSpace;
}
// A folder of its own, not tmp itself: every space's folder is walked for links on each rename or move.
const onFake = () => ({
  host: FAKE_HOST,
  folder: { kind: "existing", path: mkdtempSync(join(tmpdir(), "meatspace-qa-fake-")) },
});

test.beforeEach(async ({ page }) => {
  await page.goto("/");
});

// ---- 139: Terminals tab ----

type ApiTerminal = { id: string; name: string; cwd: string; spaceId: string };
const terminalsOf = async (page: Page, space: string) =>
  (await (await page.request.get(`/api/terminals?space=${space}`)).json()) as ApiTerminal[];
const strip = (page: Page) => page.getByRole("tablist", { name: "Terminals" });
const screen = async (page: Page) => (await page.getByTestId("terminal-text").textContent())?.replace(/\s/g, "") ?? "";
const shows = (page: Page, text: string, timeout = 10_000) =>
  expect.poll(() => screen(page), { timeout }).toContain(text.replace(/\s/g, ""));

/** Types a line into the open terminal once it's connected. */
async function run(page: Page, line: string) {
  await expect(page.getByTestId("terminal-view")).toHaveAttribute("data-state", "live");
  await page.getByTestId("terminal").click();
  await page.keyboard.type(line);
  await page.keyboard.press("Enter");
}

/** The ids of the terminals herdr-core itself has live (`hc ls`, without the finished ones). */
function liveInCore(): string[] {
  const out = execFileSync("hc", ["ls"], { env: { ...process.env, ...hcEnv }, encoding: "utf8" });
  return (JSON.parse(out) as { terminals: { address: string }[] }).terminals.map((t) => t.address);
}

test.describe("terminals", () => {
  test.skip(!withHc, "needs herdr-core");

  test("create in the space folder, run, rename, a second in a browsed folder, close the first (gone from herdr-core), reload", async ({
    page,
  }) => {
    const space = await newSpace(page, unique("QA Shells"));
    const other = await newSpace(page, unique("QA Elsewhere"));
    const pick = unique("pick").replace(/\s/g, "-");
    mkdirSync(join(projectsFixture, pick), { recursive: true });

    await page.goto(`/s/${space.id}/terminals`);
    await expect(page.getByText("No terminals")).toBeVisible();
    await shot(page, "term-0-empty");
    await page.getByRole("button", { name: "New terminal" }).click();
    await expect(strip(page).getByRole("tab", { selected: true })).toBeVisible();
    const [first] = await terminalsOf(page, space.id);
    if (!first) throw new Error("no terminal");
    // The space's Auto folder, made for it.
    expect(first.cwd).toBe((await (await page.request.get(`/api/spaces/${space.id}`)).json()).settings.folder.path);
    await run(page, "pwd; echo qa-$((6*7))");
    await shows(page, first.cwd);
    await shows(page, "qa-42");
    await shot(page, "term-2-ran");

    // Rename: empty is refused, a new name shows.
    await strip(page).getByRole("button", { name: "Rename" }).click();
    const rename = page.getByRole("dialog", { name: "Rename terminal" });
    await rename.getByLabel("Name").fill("   ");
    await expect(rename.getByRole("button", { name: "Rename" })).toBeDisabled();
    await rename.getByLabel("Name").press("Enter");
    await expect(rename).toBeVisible();
    await rename.getByLabel("Name").fill("Dev server");
    await rename.getByRole("button", { name: "Rename" }).click();
    await expect(rename).toBeHidden();
    await expect(strip(page).getByRole("tab", { name: "Dev server" })).toBeVisible();
    expect((await terminalsOf(page, space.id))[0]?.name).toBe("Dev server");

    // A second, in another folder (the API still takes a name and folder).
    const res = await page.request.post("/api/terminals", {
      data: { spaceId: space.id, name: "second", cwd: join(projectsFixture, pick) },
    });
    expect(res.ok(), await res.text()).toBe(true);
    await strip(page).getByRole("tab", { name: "second" }).click({ timeout: 10_000 });
    await run(page, "pwd");
    await shows(page, join(projectsFixture, pick));

    // Another space's Terminals tab doesn't list them.
    await page.goto(`/s/${other.id}/terminals`);
    await expect(page.getByText("No terminals")).toBeVisible();
    await page.goto(`/s/${space.id}/terminals/${encodeURIComponent(first.id)}`);
    await expect(strip(page).getByRole("tab", { name: "Dev server", selected: true })).toBeVisible();

    // Close the first: gone from the tab, the API and herdr-core.
    expect(liveInCore()).toContain(first.id);
    await strip(page).getByRole("button", { name: "Close" }).click();
    await expect(strip(page).getByRole("tab")).toHaveCount(1);
    await expect(strip(page).getByRole("tab", { name: "second", selected: true })).toBeVisible();
    expect((await page.request.get(`/api/terminals/${encodeURIComponent(first.id)}`)).status()).toBe(404);
    await expect.poll(() => liveInCore()).not.toContain(first.id);

    // A reload keeps the second, with its screen.
    await page.reload();
    await expect(strip(page).getByRole("tab", { name: "second", selected: true })).toBeVisible();
    await shows(page, join(projectsFixture, pick));
    await shot(page, "term-4-after-close-reload");
  });

  test("at phone width the keys bar works the terminal (Ctrl then c stops a command); not on a pointer screen", async ({
    page,
  }) => {
    const space = await newSpace(page, unique("QA Keys"));
    const t = (await (
      await page.request.post("/api/terminals", { data: { spaceId: space.id, name: "keys" } })
    ).json()) as ApiTerminal;
    await page.goto(`/s/${space.id}/terminals/${encodeURIComponent(t.id)}`);
    const bar = page.getByRole("toolbar", { name: "Terminal keys" });
    if (!isPhone(page)) {
      await expect(page.getByTestId("terminal-view")).toHaveAttribute("data-state", "live");
      await expect(bar).toHaveCount(0);
      return;
    }
    await expect(bar).toBeInViewport();
    await expect(page.getByTestId("terminal")).toBeInViewport();
    // Nothing wider than the screen.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await run(page, "sleep 300; echo not-$((9*9))");
    await bar.getByRole("button", { name: "Ctrl" }).click();
    await expect(bar.getByRole("button", { name: "Ctrl" })).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.type("c");
    await expect(bar.getByRole("button", { name: "Ctrl" })).toHaveAttribute("aria-pressed", "false");
    await run(page, "echo after-$((2+3))");
    await shows(page, "after-5");
    expect(await screen(page)).not.toContain("not-81");
    // Esc and the arrows send their keys without taking the focus (sh, with no line editing, echoes them).
    await bar.getByRole("button", { name: "Esc" }).click();
    await bar.getByRole("button", { name: "←" }).click();
    await shows(page, "^[^[[D");
    await page.keyboard.type("x");
    await shows(page, "^[^[[Dx");
    await shot(page, "term-5-phone-keys");
  });

  test("on another host: exiting one shell ends that terminal only; the others carry on", async ({ page }) => {
    const folder = mkdtempSync(join(tmpdir(), "meatspace-qa-remote-"));
    const remote = await newSpace(page, unique("QA Remote"), {
      host: FAKE_HOST,
      folder: { kind: "existing", path: folder },
    });
    const local = await newSpace(page, unique("QA Local"));
    const localT = (await (
      await page.request.post("/api/terminals", { data: { spaceId: local.id, name: "local" } })
    ).json()) as ApiTerminal;

    await page.goto(`/s/${remote.id}/terminals`);
    for (const [i, name] of ["one", "two"].entries()) {
      await page.getByRole("button", { name: "New terminal" }).click();
      await expect(strip(page).getByRole("tab")).toHaveCount(i + 1);
      await page.request.patch(
        `/api/terminals/${encodeURIComponent((await terminalsOf(page, remote.id))[i]?.id ?? "")}`,
        {
          data: { name },
        },
      );
      // Renamed behind the page's back: it shows at the next poll of the list, up to 5s later.
      await expect(strip(page).getByRole("tab", { name, selected: true })).toBeVisible({ timeout: 10_000 });
    }
    const [one, two] = await terminalsOf(page, remote.id);
    if (!one || !two) throw new Error("terminals missing");
    expect(one.cwd).toBe(folder);
    await run(page, "pwd; echo two-$((1+1))");
    await shows(page, folder);
    await shows(page, "two-2");

    await strip(page).getByRole("tab", { name: "one" }).click();
    await run(page, "pwd");
    await shows(page, folder);
    await run(page, "exit");
    // That one ends: gone from the list, the other shows.
    await expect
      .poll(async () => (await terminalsOf(page, remote.id)).map((t) => t.name), { timeout: 15_000 })
      .toEqual(["two"]);
    await expect(strip(page).getByRole("tab")).toHaveCount(1, { timeout: 15_000 });
    await expect(strip(page).getByRole("tab", { name: "two", selected: true })).toBeVisible();
    await run(page, "echo still-$((3+4))");
    await shows(page, "still-7");
    await shot(page, "term-6-remote-after-exit");
    expect((await terminalsOf(page, local.id)).map((t) => t.id)).toEqual([localT.id]);
    await page.goto(`/s/${local.id}/terminals`);
    await run(page, "echo local-$((4+4))");
    await shows(page, "local-8");
  });

  test("a start folder that doesn't exist is refused", async ({ page }) => {
    const space = await newSpace(page, unique("QA Bad folder"));
    const res = await page.request.post("/api/terminals", {
      data: { spaceId: space.id, cwd: join(tmpdir(), "no-such-folder-qa") },
    });
    expect(res.ok()).toBe(false);
    expect(await terminalsOf(page, space.id)).toEqual([]);
  });
});

// ---- 140: tasks table ----

type ApiTask = { id: string; name: string; lastRun?: string; running: boolean; enabled: boolean };
async function newTask(page: Page, data: object) {
  const res = await page.request.post("/api/tasks", { data });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as ApiTask;
}
const getTask = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/tasks/${id}`)).json()) as ApiTask;
const table = (page: Page) => page.locator(".ms-tasks .ms-table");
const taskRow = (page: Page, name: string) => table(page).getByRole("row", { name: `Edit ${name}` });

test("three tasks over two spaces: All tasks lists three, a Tasks tab its own; Run now goes running then ok; Last run opens its output", async ({
  page,
}) => {
  const [a, b] = [await newSpace(page, unique("QA Alpha")), await newSpace(page, unique("QA Beta"))];
  const tag = unique("qajob");
  const slow = await newTask(page, {
    name: `${tag} slow`,
    spaceId: a.id,
    schedule: "0 9 * * *",
    action: { kind: "process", command: "sleep 3; echo qa-out-$((5*5))" },
  });
  await newTask(page, {
    name: `${tag} quiet`,
    spaceId: a.id,
    schedule: "0 10 * * 1",
    action: { kind: "process", command: "true" },
    showInWhatsNew: false,
  });
  await newTask(page, {
    name: `${tag} beta`,
    spaceId: b.id,
    schedule: "*/15 * * * *",
    action: { kind: "prompt", text: "hello" },
  });

  await page.goto("/admin/tasks");
  await expect(table(page).getByRole("row", { name: new RegExp(tag) })).toHaveCount(3);
  // Columns (secondary ones are dropped on a narrow table).
  const beta = taskRow(page, `${tag} beta`);
  if (!isPhone(page)) {
    await expect(beta).toContainText(b.name);
    await expect(beta).toContainText("*/15 * * * *");
    await expect(table(page).locator("th")).toContainText(["Name", "Space", "Schedule", "Last run"]);
  }
  await expect(beta.getByRole("img", { name: "Shows in What's new" })).toBeVisible();
  await expect(taskRow(page, `${tag} quiet`).getByRole("img", { name: "Shows in What's new" })).toHaveCount(0);
  await expect(beta.getByRole("button", { name: "Run now" })).toBeEnabled();
  await shot(page, "tasks-1-all");

  // A row opens its dialog.
  await beta.click();
  const betaDialog = page.getByRole("dialog", { name: `${tag} beta` });
  await expect(betaDialog.getByRole("textbox", { name: "Prompt" })).toHaveValue("hello");
  await betaDialog.getByRole("button", { name: "Close" }).click();

  await page.goto(`/s/${b.id}/tasks`);
  await expect(table(page).getByRole("row", { name: new RegExp(tag) })).toHaveCount(1);
  await page.goto(`/s/${a.id}/tasks`);
  await expect(table(page).getByRole("row", { name: new RegExp(tag) })).toHaveCount(2);
  if (!isPhone(page)) await expect(table(page).locator("th")).not.toContainText(["Space"]);

  const row = taskRow(page, slow.name);
  await row.getByRole("button", { name: "Run now" }).click();
  await expect(row.getByRole("button", { name: /^running/ })).toBeVisible();
  await expect(row.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
  await shot(page, "tasks-2-running");
  await expect(row.getByRole("button", { name: /^ok/ })).toBeVisible({ timeout: 15_000 });
  await shot(page, "tasks-3-ok");

  // Last run opens the dialog on that run, its output in view.
  await row.getByRole("button", { name: /^ok/ }).click();
  const dialog = page.getByRole("dialog", { name: slow.name });
  const out = dialog.getByRole("region", { name: "Runs" }).getByText("qa-out-25");
  await expect(out).toBeVisible();
  await expect(out).toBeInViewport();
  await shot(page, "tasks-4-last-run");
  await dialog.getByRole("button", { name: "Close" }).click();

  // A reload keeps how it last went.
  await page.reload();
  await expect(taskRow(page, slow.name).getByRole("button", { name: /^ok/ })).toBeVisible();
});

test("Admin › Schedules: New task adds one in a chosen space; a failed run shows failed", async ({ page }) => {
  const space = await newSpace(page, unique("QA Target"));
  const name = unique("QA failing");
  await page.goto("/admin/tasks");
  await page.getByText("New schedule", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New schedule" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("combobox", { name: "Space" }).click();
  await page.getByRole("treeitem", { name: space.name }).click();
  await dialog.getByRole("radio", { name: "Command" }).check();
  await dialog.getByRole("textbox", { name: "Command" }).fill("echo oops-qa >&2; exit 3");
  await shot(page, "tasks-5-new-in-admin");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  const row = taskRow(page, name);
  await expect(row).toBeVisible();
  if (!isPhone(page)) await expect(row).toContainText(space.name);
  await row.getByRole("button", { name: "Run now" }).click();
  await expect(row.getByRole("button", { name: /^failed/ })).toBeVisible({ timeout: 15_000 });
  await row.getByRole("button", { name: /^failed/ }).click();
  const runs = page.getByRole("dialog", { name }).getByRole("region", { name: "Runs" });
  await expect(runs).toContainText("exit 3");
  await expect(runs.getByText("oops-qa")).toBeVisible();
  await page.goto(`/s/${space.id}/tasks`);
  await expect(taskRow(page, name)).toBeVisible();
});

// ---- 141: task dialog ----

const spaceInfo = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/spaces/${id}`)).json()) as { newUpdates: boolean };

test("a prompt task with Show in What's new gives its space new updates; with it off, it doesn't", async ({ page }) => {
  const [loud, quiet] = [
    await newSpace(page, unique("QA Loud"), onFake()),
    await newSpace(page, unique("QA Quiet"), onFake()),
  ];
  for (const [space, show] of [
    [loud, true],
    [quiet, false],
  ] as const) {
    await page.goto(`/s/${space.id}/tasks`);
    await page.getByText("New schedule", { exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "New schedule" });
    await dialog.getByLabel("Name").fill(`${space.name} prompt`);
    await expect(dialog.getByRole("combobox", { name: "Space" })).toHaveText(space.name);
    await dialog.getByRole("textbox", { name: "Prompt" }).fill("hello from a task");
    const sw = dialog.getByRole("switch", { name: "Show in What's new" });
    await expect(sw).toBeChecked();
    if (!show) await sw.click();
    await dialog.getByRole("button", { name: "Create" }).click();
    await expect(dialog).toBeHidden();
    // Run from All tasks: a space that's open on screen has its updates reviewed at once.
    await page.goto("/admin/tasks");
    const row = taskRow(page, `${space.name} prompt`);
    await row.getByRole("button", { name: "Run now" }).click();
    await expect(row.getByRole("button", { name: /^ok/ })).toBeVisible({ timeout: 20_000 });
  }
  expect((await spaceInfo(page, loud.id)).newUpdates).toBe(true);
  expect((await spaceInfo(page, quiet.id)).newUpdates).toBe(false);
  await page.goto("/?mode=folders");
  // Opened by its toggle once the shell is there (a phone may start on the space), never toggled shut.
  const toggle = page.getByRole("button", { name: /^Toggle spaces sidebar/ });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed", "true");
  const nav = page.getByRole("complementary", { name: "Navigator" });
  await nav
    .getByRole("group", { name: "Filter spaces" })
    .getByRole("button", { name: /^What's new/ })
    .click();
  await expect(nav.getByRole("button", { name: loud.name, exact: true })).toBeVisible();
  await expect(nav.getByRole("button", { name: quiet.name, exact: true })).toHaveCount(0);
  await shot(page, "dialog-1-whats-new");
});

test("a command task with Result to another space delivers its output to that space's queue", async ({ page }) => {
  const source = await newSpace(page, unique("QA Source"));
  const inbox = await newSpace(page, unique("QA Inbox"), onFake());
  const name = unique("QA report");
  await page.goto(`/s/${source.id}/tasks`);
  await page.getByText("New schedule", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New schedule" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("radio", { name: "Command" }).check();
  await dialog.getByRole("textbox", { name: "Command" }).fill("echo delivered-$((8*8)); pwd");
  await expect(dialog.getByRole("textbox", { name: "Prompt" })).toHaveCount(0);
  await dialog.getByRole("combobox", { name: "Send the result to" }).click();
  await page.getByRole("treeitem", { name: inbox.name }).click();
  await shot(page, "dialog-2-command-result-to");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(dialog).toBeHidden();
  const row = taskRow(page, name);
  await row.getByRole("button", { name: "Run now" }).click();
  await expect(row.getByRole("button", { name: /^ok/ })).toBeVisible({ timeout: 15_000 });

  // It reaches the Inbox space's agent, through its queue.
  await expect
    .poll(
      async () => {
        const agent = (await (await page.request.get(`/api/spaces/${inbox.id}/agent`)).json()) as { id: string } | null;
        if (!agent) return "";
        const entries = (await (await page.request.get(`/api/agents/sessions/${agent.id}/inbox`)).json()) as {
          text: string;
          kind: string;
        }[];
        return entries.map((e) => `${e.kind}:${e.text}`).join("\n");
      },
      { timeout: 15_000 },
    )
    .toMatch(/task_output:.*delivered-64/s);
  // The source space has no agent started for it.
  expect(await (await page.request.get(`/api/spaces/${source.id}/agent`)).json()).toBeNull();
  await page.goto(`/s/${inbox.id}`);
  await expect(page.getByRole("tabpanel", { name: "Chat" })).toContainText("delivered-64");
  await shot(page, "dialog-3-inbox-chat");
});

test("a disabled task doesn't run on its schedule (an enabled one beside it does) and can't be run now", async ({
  page,
}) => {
  test.setTimeout(150_000);
  const space = await newSpace(page, unique("QA Schedule"));
  const tag = unique("qaminute");
  const on = await newTask(page, {
    name: `${tag} on`,
    spaceId: space.id,
    schedule: "* * * * *",
    action: { kind: "process", command: "echo ran" },
  });
  const off = await newTask(page, {
    name: `${tag} off`,
    spaceId: space.id,
    schedule: "* * * * *",
    action: { kind: "process", command: "echo ran" },
  });
  // Disabled in its dialog.
  await page.goto(`/s/${space.id}/tasks`);
  await taskRow(page, off.name).click();
  const dialog = page.getByRole("dialog", { name: off.name });
  await dialog.getByRole("switch", { name: "On", exact: true }).click();
  await expect(dialog.getByText("Saved")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(taskRow(page, off.name)).toContainText("off");
  await expect(taskRow(page, off.name).getByRole("button", { name: "Run now" })).toBeDisabled();
  expect((await page.request.post(`/api/tasks/${off.id}/run`)).status()).toBe(409);
  await shot(page, "dialog-4-disabled");

  await expect
    .poll(async () => (await getTask(page, on.id)).lastRun, { timeout: 75_000, intervals: [2000] })
    .toBeTruthy();
  expect((await getTask(page, off.id)).lastRun).toBeUndefined();
  await page.reload();
  await taskRow(page, off.name).click();
  await expect(page.getByRole("dialog", { name: off.name }).getByText("No runs yet")).toBeVisible();
  await expect(
    page.getByRole("dialog", { name: off.name }).getByRole("switch", { name: "On", exact: true }),
  ).not.toBeChecked();
});

test("past runs: each run listed newest first with its own output; edits persist over a reload", async ({ page }) => {
  const space = await newSpace(page, unique("QA Runs"));
  mkdirSync(projectsFixture, { recursive: true });
  const folder = mkdtempSync(join(projectsFixture, "qa-cwd-"));
  const task = await newTask(page, {
    name: unique("QA counter"),
    spaceId: space.id,
    schedule: "0 9 * * *",
    action: {
      kind: "process",
      command: "n=$(cat count 2>/dev/null || echo 0); n=$((n+1)); echo $n > count; echo run-$n",
      cwd: folder,
    },
  });
  await page.goto(`/s/${space.id}/tasks`);
  const row = taskRow(page, task.name);
  for (let i = 0; i < 2; i++) {
    await row.getByRole("button", { name: "Run now" }).click();
    await expect(row.getByRole("button", { name: "Run now" })).toBeEnabled({ timeout: 15_000 });
  }
  await row.click();
  const dialog = page.getByRole("dialog", { name: task.name });
  await expect(dialog.getByRole("textbox", { name: "Command" })).toHaveValue(/run-\$n/);
  await expect(dialog.getByLabel("Folder")).toHaveValue(folder);
  const runs = dialog.getByRole("region", { name: "Runs" });
  const runRows = runs.locator(".ms-task-run");
  await expect(runRows).toHaveCount(2);
  await runRows.nth(1).getByRole("button").first().click();
  await expect(runs.getByText("run-1", { exact: true })).toBeVisible();
  await runRows.nth(0).getByRole("button").first().click();
  await expect(runs.getByText("run-2", { exact: true })).toBeVisible();
  await shot(page, "dialog-5-runs");

  // Edits save as made and survive a reload.
  await dialog.getByRole("textbox", { name: "Schedule" }).fill("30 6 * * 1-5");
  await dialog.getByRole("textbox", { name: "Name" }).fill(`${task.name} edited`);
  await expect(dialog.getByText("Saved")).toBeVisible();
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.reload();
  const edited = taskRow(page, `${task.name} edited`);
  await expect(edited).toContainText("Every weekday at 6:30");
  await edited.click();
  const again = page.getByRole("dialog", { name: `${task.name} edited` });
  await expect(again.getByRole("textbox", { name: "Schedule" })).toHaveValue("30 6 * * 1-5");
  await expect(again.getByRole("region", { name: "Runs" }).locator(".ms-task-run")).toHaveCount(2);

  // A bad schedule isn't saved.
  await again.getByRole("textbox", { name: "Schedule" }).fill("every day");
  await again.getByRole("button", { name: "Close" }).click();
  const stored = (await (await page.request.get(`/api/tasks/${task.id}`)).json()) as { schedule: string };
  expect(stored.schedule).toBe("30 6 * * 1-5");
});
