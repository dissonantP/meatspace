import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FAKE_HOST, projectsFixture as projects } from "../playwright.config";
import { saveClientConfig } from "../server/src/client/config";
import { run } from "../server/src/client/run";
import { fakeBox } from "../server/src/machines/testing/box";

// Moving a space to another machine from its settings (task 440).

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A space with a folder that has one file in it. */
async function makeSpace(page: Page) {
  const name = unique("Shop");
  const folder = join(projects, name.toLowerCase());
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "notes.md"), "hi");
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path: folder } } },
  });
  return { id: ((await res.json()) as { id: string }).id, name, folder };
}

const hostOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { settings: { host?: string } }).settings.host;

async function openSettings(page: Page, { id, name }: { id: string; name: string }) {
  await page.goto(`/s/${id}`);
  const view = page.getByRole("region", { name, exact: true });
  await view.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  return page.getByRole("dialog", { name, exact: true });
}

async function chooseHost(page: Page, host: string) {
  await page.getByRole("combobox", { name: "Machine" }).click();
  await page.getByRole("option", { name: host, exact: true }).click();
}

/** Starts it, once no other test's move is under way: the server runs one at a time. */
async function startMove(dialog: Locator) {
  await expect(async () => {
    const retry = dialog.getByRole("button", { name: "Retry" });
    if (await retry.isVisible()) await retry.click();
    await dialog.getByRole("button", { name: "Move files and chat" }).click({ timeout: 2_000 });
    await expect(dialog).toBeHidden({ timeout: 2_000 });
  }).toPass({ timeout: 60_000 });
}

test("a space's files go to another machine and back, and its settings name where it is", async ({ page }, info) => {
  test.setTimeout(150_000);
  const box = fakeBox();
  const host = unique("box");
  const work = join(box.home, "work");
  mkdirSync(work);
  saveClientConfig(box.dir, { folders: [work], terminals: false });
  const stop = new AbortController();
  const running = run(box.dir, { log: () => undefined, signal: stop.signal });
  try {
    await page.request.put(`/api/hosts/${host}`, { data: { client: true, prefix: box.prefix } });
    const connected = async () =>
      ((await (await page.request.get("/api/hosts")).json()) as { name: string; connected: boolean }[]).find(
        (h) => h.name === host,
      )?.connected;
    await expect.poll(connected, { timeout: 30_000 }).toBe(true);
    const space = await makeSpace(page);
    const settings = await openSettings(page, space);
    await chooseHost(page, host);
    const dialog = page.getByRole("dialog", { name: `Move ${space.name} to ${host}` });
    await expect(dialog.getByText("1 file (2 B)")).toBeVisible();
    await startMove(dialog);
    const moved = page.getByRole("dialog", { name: `Moved ${space.name} to ${host}` });
    await expect(moved.getByText(space.folder)).toBeVisible({ timeout: 30_000 });
    await moved.getByRole("button", { name: "Close" }).click();
    await expect(settings.getByRole("combobox", { name: "Machine" })).toContainText(host);
    await expect(settings.getByRole("button", { name: "Show the old copy" })).toBeVisible();

    expect(await hostOf(page, space.id)).toBe(host);
    const [there = ""] = readdirSync(work);
    expect(readFileSync(join(work, there, "notes.md"), "utf8")).toBe("hi");
    expect(existsSync(join(space.folder, "notes.md"))).toBe(true);

    writeFileSync(join(work, there, "notes.md"), "back");
    await chooseHost(page, "local");
    const back = page.getByRole("dialog", { name: `Move ${space.name} to local` });
    await expect(
      back.getByText(`The folder it had on local before isn't updated or used: ${space.folder}`),
    ).toBeVisible();
    await page.screenshot({ path: info.outputPath("move-back.png") });
    await back.getByText(`Left behind: git hooks`).scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath("move-back-end.png") });
    await startMove(back);
    const returned = page.getByRole("dialog", { name: `Moved ${space.name} to local` });
    await expect(returned.getByText(join(work, there))).toBeVisible({ timeout: 30_000 });
    await returned.getByRole("button", { name: "Close" }).click();
    await expect.poll(() => hostOf(page, space.id)).toBe("local");
    const folder = await settings.getByRole("textbox", { name: "Folder" }).inputValue();
    expect(folder).not.toBe(space.folder);
    expect(readFileSync(join(folder, "notes.md"), "utf8")).toBe("back");
    expect(readFileSync(join(space.folder, "notes.md"), "utf8")).toBe("hi");
    await page.request.delete(`/api/spaces/${space.id}`);
  } finally {
    await page.request.delete(`/api/hosts/${host}`);
    stop.abort();
    await running;
  }
});

test("starting empty there leaves the files, closing changes nothing, and switching back finds them", async ({
  page,
}, info) => {
  const space = await makeSpace(page);
  const settings = await openSettings(page, space);
  await chooseHost(page, FAKE_HOST);
  const dialog = page.getByRole("dialog", { name: `Move ${space.name} to ${FAKE_HOST}` });
  // It's reached without the client, so nothing can be moved to it.
  await expect(dialog.getByRole("alert")).toContainText(`${FAKE_HOST} isn't connected through Meatspace's client`);
  await expect(dialog.getByRole("button", { name: "Move files and chat" })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(await hostOf(page, space.id)).toBeUndefined();

  await chooseHost(page, FAKE_HOST);
  await dialog.getByRole("button", { name: "Start empty there" }).click();
  await expect(dialog).toBeHidden();
  await expect(settings.getByRole("status")).toHaveText("Saved");
  expect(await hostOf(page, space.id)).toBe(FAKE_HOST);
  expect(existsSync(join(space.folder, "notes.md"))).toBe(true);

  // Nothing to leave behind there, so it switches straight back, to the folder it had.
  await chooseHost(page, "local");
  await expect.poll(() => hostOf(page, space.id)).toBe("local");
  await expect(settings.getByRole("textbox", { name: "Folder" })).toHaveValue(space.folder);

  // From another machine, with a folder there: it says what stays behind.
  await page.request.patch(`/api/spaces/${space.id}`, {
    data: { settings: { host: FAKE_HOST, folder: { kind: "existing", path: projects } } },
  });
  await openSettings(page, space);
  await chooseHost(page, "local");
  const back = page.getByRole("dialog", { name: `Move ${space.name} to local` });
  await expect(back.getByText(`It uses the old folder on local, ${space.folder}`)).toBeVisible();
  await page.screenshot({ path: info.outputPath("switch-back.png") });
  await back.getByRole("button", { name: "Switch without copying" }).click();
  await expect(back).toBeHidden();
  await expect.poll(() => hostOf(page, space.id)).toBe("local");
});

// What each stage says, on made-up answers.
test("says what blocks it and what will differ, then how it goes, and how it ended", async ({ page }, info) => {
  const space = await makeSpace(page);
  const host = FAKE_HOST;
  const plain = {
    spaces: [{ id: space.id, name: space.name }],
    subspaces: ["Orders", "Returns"].map((name) => ({ id: name.toLowerCase(), name })),
    sharing: [] as string[],
  };
  const warnings = [
    `Runs in Auto there: ${host} doesn't allow Bypass (${space.name}, Orders, Returns).`,
    "node_modules has to be installed again there (Orders, Returns).",
    `${host} is set to Replies only: agents there can only answer agents that message them first. You can change it in Admin\u00a0›\u00a0Hosts.`,
    "Programs, logins, MCP servers and hooks set up on local don't come along.",
  ];
  let check = { ...plain, files: 1284, bytes: 734_003_200, blockers: [] as string[], warnings };
  let status: unknown = null;
  await page.route(/\/machine-move(\?|$)/, (route) => {
    if (route.request().method() === "GET") return route.fulfill({ json: check });
    status = { state: "moving", host, step: "files", bytes: 262_144_000, total: 734_003_200 };
    return route.fulfill({ status: 202, json: status });
  });
  await page.route(/\/machine-move\/status$/, (route) => route.fulfill({ json: status }));
  const shot = async (name: string) => {
    await page.screenshot({ path: info.outputPath(`${name}.png`) });
    if (info.project.name !== "laptop") return;
    const size = page.viewportSize();
    await page.setViewportSize({ width: 882, height: 1104 });
    await page.screenshot({ path: info.outputPath(`${name}-foldable.png`) });
    if (size) await page.setViewportSize(size);
  };

  const settings = await openSettings(page, space);
  await chooseHost(page, host);
  const dialog = page.getByRole("dialog", { name: `Move ${space.name} to ${host}` });
  const start = dialog.getByRole("button", { name: "Move files and chat" });
  await expect(dialog.getByText(warnings[0] as string)).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(start).toBeEnabled();
  await shot("check");
  await dialog.getByRole("button", { name: "Cancel" }).click();

  check = {
    ...check,
    sharing: ["Till"],
    blockers: ["Till shares these files: move it along too.", "Its agent is working (Orders, Returns)."],
  };
  await chooseHost(page, host);
  await expect(dialog.getByRole("alert")).toContainText("Its agent is working");
  await expect(start).toBeDisabled();
  await shot("blocked");
  check = { ...check, blockers: check.blockers.slice(0, 1) };
  await dialog.getByRole("button", { name: "Check again" }).click();
  await expect(dialog.getByRole("alert")).not.toContainText("Its agent is working");
  check = { ...check, blockers: [] };
  await dialog.getByRole("switch", { name: "With Till, which shares these files" }).click();
  await expect(start).toBeEnabled();

  await start.click();
  const going = page.getByRole("dialog", { name: `Moving ${space.name} to ${host}` });
  await expect(going.getByRole("status")).toContainText("250 MB of 700 MB");
  await shot("progress");
  // It goes on with the dialog closed.
  await going.getByRole("button", { name: "Close" }).click();
  await settings.getByRole("button", { name: `Moving to ${host}` }).click();
  await expect(going.getByRole("status")).toContainText("250 MB of 700 MB");

  status = { state: "failed", host, error: `There isn't enough room on ${host}: 512 MB free, 735 MB needed.` };
  const failed = page.getByRole("dialog", { name: `Couldn't move ${space.name} to ${host}` });
  await expect(failed.getByRole("alert")).toContainText("There isn't enough room");
  await shot("failed");
  await failed.getByRole("button", { name: "Check again" }).click();
  await start.click();
  await expect(going.getByRole("progressbar", { name: "Files copied" })).toBeVisible();
  // The settings notice how it ended with the dialog closed.
  await going.getByRole("button", { name: "Close" }).click();
  status = { state: "done", host, copies: [space.folder] };
  const done = page.getByRole("dialog", { name: `Moved ${space.name} to ${host}` });
  await settings.getByRole("button", { name: "Show the old copy" }).click();
  await expect(done.getByText(space.folder)).toBeVisible();
  await shot("done");
  await done.getByRole("button", { name: "Close" }).click();
  await shot("settings-after");
});
