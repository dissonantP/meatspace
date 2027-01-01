// Two Meatspaces on this machine (see linked-servers.ts): A dials B, and B gives A full access.
import { type ChildProcess, spawn } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { saveClientConfig } from "../server/src/client/config";
import { fakeBox } from "../server/src/machines/testing/box";
import { json, linkNamed, linkUp, logIn, type Server, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];
const root = join(import.meta.dirname, "..");

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

let a: Server;
let b: Server;
let support: string;
let onA: string;
let onB: string;
/** The folder of the space Support, on B. */
let at: string;
let client: ChildProcess | undefined;
let ports: string;

const gives = { spaces: "all", level: "chat-only", items: [], account: false };
const give = async (more: object) =>
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { gives: { ...gives, ...more } } })).ok()).toBe(true);
const api = (path: string) => `/api/linked/${onA}/api/spaces/${support}${path}`;
const operates = async () => (await json<{ operate: boolean }[]>(await a.api.get("/api/linked")))[0]?.operate;

/** Writes to the space of B from A's App. */
async function say(page: Page, text: string) {
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
}

/** A new server's notifications reach nobody, and the pop-up saying so takes a row on a phone. */
const quietly = (page: Page) =>
  page.addInitScript(() =>
    localStorage.setItem("meatspace.popped", JSON.stringify({ notifications: ["device", Date.now()] })),
  );

test.beforeAll(async () => {
  const port = 8760 + 10 * PROJECTS.indexOf(test.info().project.name);
  const folder = join(tmpdir(), `meatspace-e2e-operate-${port}`);
  rmSync(folder, { recursive: true, force: true });
  at = join(folder, "support");
  ports = folder;
  mkdirSync(join(at, ".git"), { recursive: true });
  writeFileSync(join(at, "notes.md"), "# Notes\n\nfrom the server\n\n![a picture](http://elsewhere.invalid/x.png)\n");
  writeFileSync(join(at, "a.txt"), "plain\u200Btext\n");
  a = await started(port);
  b = await started(port + 1);
  const data = {
    name: "Support",
    settings: { host: "fake", folder: { kind: "existing", path: at } },
  };
  support = (await json<{ id: string }>(await b.api.post("/api/spaces", { data }))).id;
  expect((await b.api.post(`/api/spaces/${support}/agent/prompt`, { data: { text: "hi" } })).ok()).toBe(true);
  await linkUp(folder, a, b, "server", "laptop");
  onA = (await linkNamed(a, "server")).id;
  onB = (await linkNamed(b, "laptop")).id;
  await expect.poll(async () => (await linkNamed(a, "server")).reachable, { timeout: 30_000 }).toBe(true);
});

test.afterAll(async () => {
  client?.kill();
  await a?.stop();
  await b?.stop();
});

test("below full access nothing is operated", async () => {
  await give({});
  await expect.poll(async () => (await linkNamed(a, "server")).spaces.length, { timeout: 15_000 }).toBeGreaterThan(0);
  expect(await operates()).toBe(false);
  expect((await a.api.get(api("/agent"))).status()).toBe(403);
});

test("full access is chosen in the link's settings, after asking", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/operate-${name}-${info.project.name}.png` });
  await logIn(page, b);
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "laptop" }).click();
  const dialog = page.locator(".ms-admin-section");
  await dialog.getByRole("radio", { name: /^Full access/ }).check();
  await shot("settings");
  await dialog.getByRole("button", { name: "Save" }).click();
  const asked = page.getByRole("dialog", { name: "Give laptop full access?" });
  await expect(asked).toBeVisible();
  await shot("confirm");
  await asked.getByRole("button", { name: "Give full access" }).click();
  await expect.poll(operates, { timeout: 30_000 }).toBe(true);
});

test("its needs-you mark shows here, and is cleared and set from here", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/operate-needs-${name}-${info.project.name}.png` });
  const marked = async () =>
    (await json<{ settings: { needsYou?: boolean } }>(await b.api.get(`/api/spaces/${support}`))).settings.needsYou;
  /** Its agent there asks for something, by the marker its reply ends with. */
  const ask = async () => {
    const data = { text: "which one? <needs-you/>" };
    expect((await b.api.post(`/api/spaces/${support}/agent/prompt`, { data })).ok()).toBe(true);
    await expect.poll(marked, { timeout: 30_000 }).toBe(true);
  };
  const list = page.getByRole("region", { name: "Spaces on server" });
  const row = list.locator(".ms-row", { has: page.getByRole("button", { name: "Support", exact: true }) });
  const mark = row.getByRole("img", { name: "Needs you" });
  const sidebar = async () => {
    if (info.project.name === "phone") await page.getByRole("button", { name: /Toggle spaces sidebar/ }).click();
  };
  const pick = async (more: Locator, item: string) => {
    await more.click();
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  };
  await ask();
  await logIn(page, a);
  await quietly(page);

  // Without full access it's seen, and nothing can be done about it from here.
  await give({});
  await expect.poll(operates, { timeout: 30_000 }).toBe(false);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await sidebar();
  await expect(mark).toBeVisible();
  await expect(row.getByRole("button", { name: "More" })).toHaveCount(0);
  await give({ level: "full" });
  await expect.poll(operates, { timeout: 30_000 }).toBe(true);

  await page.reload();
  await sidebar();
  await expect(mark).toBeVisible();
  // A closed part still says it.
  await list.getByRole("button", { name: "Collapse server" }).first().click();
  await expect(list.getByRole("img", { name: "Needs you" })).toBeVisible();
  await list.getByRole("button", { name: "Expand server" }).first().click();
  await shot("row");
  await row.hover();
  await pick(row.getByRole("button", { name: "More" }), "Clear needs you");
  await expect(mark).toHaveCount(0);
  expect(await marked()).toBeFalsy();
  await row.hover();
  await pick(row.getByRole("button", { name: "More" }), "Needs you");
  await expect(mark).toBeVisible();
  expect(await marked()).toBe(true);

  // From the space's title, as one of this one's own.
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  const title = page.getByRole("region", { name: "Support", exact: true }).locator(".ms-space-titlebar");
  await pick(title.getByRole("button", { name: "More" }), "Clear needs you");
  await expect.poll(marked).toBeFalsy();
  await shot("title");

  // Writing to it from here answers it.
  await ask();
  await say(page, "the first one");
  await expect.poll(marked, { timeout: 30_000 }).toBeFalsy();
  await sidebar();
  await expect(mark).toHaveCount(0, { timeout: 30_000 });
});

test("its chat is operated: a question answered, a turn stopped", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/operate-${name}-${info.project.name}.png` });
  await logIn(page, a);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await say(page, "ask");
  await expect(page.getByText("Which database?")).toBeVisible();
  await shot("question");
  await page.getByText("Postgres").click();
  await page.getByText("Redis").click();
  await page.getByRole("textbox", { name: "Note" }).fill("x");
  await page.locator(".ms-ask").getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(/answer: .*"db":"pg"/)).toBeVisible();

  await say(page, "wait");
  await page.getByRole("button", { name: "Stop" }).click();
  await expect(page.getByRole("button", { name: "Stop" })).toHaveCount(0);
  await shot("chat");
});

test("a queued message shows once, and taken back it's just gone", async ({ page }) => {
  await logIn(page, a);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await say(page, "wait");
  await expect(page.getByRole("button", { name: "Stop" })).toBeVisible();
  await say(page, "never mind this");
  await page.getByRole("button", { name: /Queued/ }).click();
  await expect(page.getByText("never mind this")).toHaveCount(1);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("never mind this")).toHaveCount(0);
  // Long enough for the other side to have been asked how it stands.
  await page.waitForTimeout(7000);
  await expect(page.getByText(/wasn’t sent/)).toHaveCount(0);
  await page.getByRole("button", { name: "Stop" }).click();
});

test("an image pasted into its chat shows as one here and there", async ({ page }, info) => {
  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  // The operated chat's box, which takes files: not the plain one shown until the other side has answered.
  await expect(page.getByRole("button", { name: "Attach files" })).toBeVisible();
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.evaluate((el) => {
    const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVR4nGP4z8DAwMDAwAAAAP//AwBSxwP9AAAAAElFTkSuQmCC";
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(png), (c) => c.charCodeAt(0))], "pasted.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(page.getByText("pasted.png").first()).toBeVisible();
  await say(page, "look at this");
  const thumb = page.locator(".ms-chat-thumbs img");
  await expect.poll(() => thumb.evaluate((i: HTMLImageElement) => i.naturalWidth).catch(() => 0)).toBe(2);
  await page.screenshot({ path: `test-results/shots/operate-image-${info.project.name}.png` });

  await logIn(page, b);
  await page.goto(`${b.base}/s/${support}/chat`);
  await expect.poll(() => thumb.evaluate((i: HTMLImageElement) => i.naturalWidth).catch(() => 0)).toBe(2);
});

test("its files are read and saved, but for what has programs run", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/operate-${name}-${info.project.name}.png` });
  expect(await json(await a.api.get(api("/files?dir=")))).toContainEqual({ name: "a.txt", folder: false });
  const text = await a.api.get(api("/text/a.txt"));
  // As it is, the characters that aren't shown too: saved again it mustn't be changed.
  expect((await json<{ text: string }>(text)).text).toBe("plain\u200Btext\n");
  const saved = await a.api.put(api("/text/a.txt"), {
    data: { text: "new\n" },
    headers: { "if-match": `"${(await text.json()).version}"` },
  });
  expect(saved.ok(), await saved.text()).toBe(true);
  expect(readFileSync(join(at, "a.txt"), "utf8")).toBe("new\n");
  const bytes = await a.api.get(api("/file/a.txt"));
  expect(bytes.headers()["content-security-policy"]).toContain("sandbox");
  expect(await bytes.text()).toBe("new\n");
  expect((await a.api.head(api("/file/a.txt"))).headers()["content-length"]).toBe("4");
  for (const path of ["/text/.git/config", "/docs/.claude/x", "/text/%2Egit/config"]) {
    const no = await a.api.put(api(path), { data: { text: "x" }, headers: { "if-match": '"absent"' } });
    expect(no.status(), path).toBe(403);
  }

  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await page.getByRole("tab", { name: "Files" }).click();
  await page.getByRole("radiogroup", { name: "Files" }).getByText("Docs").click();
  await page.getByRole("navigation", { name: "Docs" }).getByRole("button", { name: "notes" }).click();
  await expect(page.getByText("from the server")).toBeVisible();
  await expect(page.getByText("a picture")).toBeVisible();
  await expect(page.locator('img[src*="elsewhere.invalid"]')).toHaveCount(0);
  await shot("docs");
});

test("the other side refuses what isn't listed, and a mode past the link's loosest", async () => {
  for (const path of ["/agent/../../../linked", "/deletion", ""]) expect((await a.api.get(api(path))).ok()).toBe(false);
  expect((await a.api.get(`/api/linked/${onA}/api/linked`)).status()).toBe(404);
  const loose = await a.api.put(api("/agent/mode"), { data: { modeId: "bypassPermissions" } });
  expect(loose.status()).toBe(403);
});

test("its schedules are made, run, turned off and deleted from here", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/operate-${name}-${info.project.name}.png` });
  const tasks = `/api/linked/${onA}/api/tasks`;
  const never = "0 0 1 1 *";
  const command = { name: "Back up", spaceId: support, schedule: never, action: { kind: "process", command: "true" } };
  // Made there: from here it's only seen, turned off and deleted.
  const made = await json<{ id: string }>(await b.api.post("/api/tasks", { data: command }));
  expect((await a.api.post(tasks, { data: command })).status()).toBe(403);
  expect((await a.api.post(`${tasks}/${made.id}/run`, { data: {} })).status()).toBe(403);
  const other = { ...command, action: { kind: "process", command: "false" } };
  expect((await a.api.put(`${tasks}/${made.id}`, { data: other })).status()).toBe(403);
  expect((await a.api.post(`${tasks}/${made.id}/here`, { data: {} })).status()).toBe(404);

  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await page.getByRole("tab", { name: "Scheduled" }).click();
  await page.getByRole("button", { name: "New schedule" }).click();
  const fresh = page.getByRole("dialog", { name: "New schedule" });
  await expect(fresh.getByRole("radiogroup", { name: "Does" })).toHaveCount(0);
  await fresh.getByRole("textbox", { name: "Name" }).fill("Ask");
  await fresh.getByRole("textbox", { name: "Prompt" }).fill("scheduled from here");
  await shot("new-schedule");
  await fresh.getByRole("button", { name: "Create" }).click();
  await expect(page.getByText(/Scheduled “Ask”/)).toBeVisible();
  // By its row: the table may still be without the new one, and Back up's button never gets enabled.
  await page.getByRole("row", { name: "Edit Ask" }).getByRole("button", { name: "Run now" }).click();
  await expect(page.getByRole("button", { name: /^ok / }).first()).toBeVisible({ timeout: 30_000 });
  await shot("scheduled");

  // Its runs, with what the agent answered there.
  await page.getByRole("button", { name: /^ok / }).first().click();
  const edit = page.getByRole("dialog", { name: "Ask" });
  await expect(edit.locator(".ms-task-reply")).toContainText("scheduled from here");
  await shot("run");
  await edit.getByRole("textbox", { name: "Prompt" }).fill("changed from here");
  await expect(edit.getByText("Saved", { exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const there = async () => json<{ name: string; enabled: boolean; action: object }[]>(await b.api.get("/api/tasks"));
  await expect
    .poll(async () => (await there()).find((t) => t.name === "Ask")?.action)
    .toMatchObject({
      text: "changed from here",
    });

  await page.getByRole("button", { name: "New heartbeat" }).click();
  const beat = page.getByRole("dialog", { name: "New heartbeat" });
  await beat.getByRole("textbox", { name: "Prompt" }).fill("beat");
  await beat.getByRole("button", { name: "Create" }).click();
  await expect.poll(async () => (await there()).map((t) => t.name)).toContain("Heartbeat");

  await page.getByText("Back up", { exact: true }).click();
  const fixed = page.getByRole("dialog", { name: "Back up" });
  await expect(fixed.getByText("A command schedule can only be changed and run on server.")).toBeVisible();
  await shot("command");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "More for Back up" }).click();
  await page.getByRole("menuitem", { name: "Turn off" }).click();
  await expect.poll(async () => (await there()).find((t) => t.name === "Back up")?.enabled).toBe(false);
  await page.getByRole("button", { name: "More for Back up" }).click();
  await expect(page.getByRole("menuitem", { name: "Turn on" })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete" }).click();
  await expect.poll(async () => (await there()).map((t) => t.name)).not.toContain("Back up");

  // A space the link doesn't show: neither listed nor reached.
  const data = { name: "Private", settings: { host: "fake" } };
  const hidden = (await json<{ id: string }>(await b.api.post("/api/spaces", { data }))).id;
  const secret = { name: "Secret", spaceId: hidden, schedule: never, action: { kind: "prompt", text: "secret" } };
  const theirs = await json<{ id: string }>(await b.api.post("/api/tasks", { data: secret }));
  await give({ level: "full", spaces: [support] });
  await expect.poll(async () => (await a.api.get(`${tasks}/${theirs.id}`)).status()).toBe(403);
  expect((await a.api.get(`${tasks}?space=${hidden}`)).ok()).toBe(true);
  expect(await (await a.api.get(tasks)).text()).not.toContain("secret");
  expect((await a.api.get(`/api/linked/${onA}/api/activity/sessions/task-${theirs.id}`)).status()).toBe(403);
  expect((await a.api.post(tasks, { data: secret })).status()).toBe(403);
  await give({ level: "full" });
});

test("what can't be saved there is said here, and a change made there is kept", async ({ page }) => {
  const said: string[] = [];
  page.on("dialog", (d) => {
    said.push(d.message());
    void d.accept();
  });
  const data = { name: "Mine", spaceId: support, schedule: "0 3 * * *", action: { kind: "prompt", text: "first" } };
  const { id } = await json<{ id: string }>(await a.api.post(`/api/linked/${onA}/api/tasks`, { data }));
  const there = async () =>
    (await json<{ id: string; action: { text: string } }[]>(await b.api.get("/api/tasks"))).find((t) => t.id === id)
      ?.action.text;
  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await page.getByRole("tab", { name: "Scheduled" }).click();
  const dialog = page.getByRole("dialog", { name: "Mine" });
  const prompt = dialog.getByRole("textbox", { name: "Prompt" });
  const open = async () => {
    await page.getByText("Mine", { exact: true }).click();
    await expect(prompt).toBeVisible();
  };

  // Changed there while it's open here: theirs stays.
  await open();
  const theirs = { ...data, action: { kind: "prompt", text: "changed there" } };
  expect((await b.api.put(`/api/tasks/${id}`, { data: theirs })).ok()).toBe(true);
  await prompt.fill("typed over it");
  await expect(dialog.getByText(/changed there meanwhile/)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect.poll(() => said.join()).toContain("typed over it");
  expect(await there()).toBe("changed there");

  // Edited while the other side is off, and changed there before the edit gets there.
  await open();
  await b.stop();
  await prompt.fill("typed while off");
  await expect(dialog.getByText(/Not saved/)).toBeVisible({ timeout: 30_000 });
  await page.keyboard.press("Escape");
  await b.start();
  const newer = { ...data, action: { kind: "prompt", text: "newer there" } };
  expect((await b.api.put(`/api/tasks/${id}`, { data: newer })).ok()).toBe(true);
  await expect.poll(() => said.join(), { timeout: 60_000 }).toContain("typed while off");
  expect(await there()).toBe("newer there");

  // Run now while it's off: what that said goes once it's back.
  await expect(page.getByRole("button", { name: "Run now" }).first()).toBeVisible();
  await b.stop();
  await page.getByRole("row", { name: "Edit Mine" }).getByRole("button", { name: "Run now" }).click();
  await expect(page.getByText(/can't be reached/).first()).toBeVisible();
  await b.start();
  await expect(page.getByText(/can't be reached/)).toHaveCount(0, { timeout: 60_000 });

  // The space isn't shown any more, then the access goes, with the dialog open.
  for (const taken of [{ level: "full", spaces: [] }, {}]) {
    await page.reload();
    await page.getByRole("tab", { name: "Scheduled" }).click();
    await open();
    const words = `typed as taken back ${said.length}`;
    await give(taken);
    await prompt.fill(words);
    await expect.poll(() => said.join(), { timeout: 60_000 }).toContain(words);
    expect(await there()).toBe("newer there");
    await give({ level: "full" });
    await expect.poll(operates, { timeout: 30_000 }).toBe(true);
  }
  expect((await a.api.delete(`/api/linked/${onA}/api/tasks/${id}`)).ok()).toBe(true);
});

test("its tasks are added, reworded, finished and removed from here", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/operate-${name}-${info.project.name}.png` });
  type Card = { id?: string; title?: string; status: string };
  const there = async () => {
    const board = await json<Record<string, Card[]>>(await b.api.get(`/api/requests?space=${support}`));
    return ["blocked", "running", "queued", "sleeping", "done"].flatMap((list) => board[list] as Card[]);
  };
  const titled = async (title: string) => (await there()).find((c) => c.title === title);
  expect((await b.api.post("/api/requests", { data: { space: support, title: "Made there" } })).ok()).toBe(true);
  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await page.getByRole("tab", { name: "Tasks" }).click();
  await expect(page.getByRole("button", { name: "Made there" })).toBeVisible();
  await page.getByRole("button", { name: "Add task" }).click();
  await page.getByRole("dialog", { name: "Add task" }).getByRole("textbox", { name: "Name" }).fill("Made from here");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByRole("button", { name: "Made from here" })).toBeVisible();
  await expect.poll(async () => !!(await titled("Made from here"))).toBe(true);
  await shot("tasks");

  await page.getByRole("button", { name: "Made from here" }).click();
  const details = page.getByRole("dialog", { name: "Made from here" });
  await expect(details.getByRole("button", { name: "Open chat" })).toBeVisible();
  await shot("task");
  await details.getByRole("button", { name: "Open chat" }).click();
  await expect(page.getByRole("tab", { name: "Chat" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "Tasks" }).click();
  await page.getByRole("button", { name: "Made from here" }).click();
  await details.getByRole("button", { name: "Edit" }).click();
  await page.getByRole("dialog", { name: "Edit card" }).getByRole("textbox", { name: "Name" }).fill("Reworded here");
  await page.getByRole("button", { name: "Save" }).click();
  await expect.poll(async () => !!(await titled("Reworded here"))).toBe(true);
  // The open card keeps up with it.
  const reworded = page.getByRole("dialog", { name: "Reworded here" });
  await reworded.getByRole("button", { name: "Finish" }).click();
  await expect.poll(async () => (await titled("Reworded here"))?.status).toBe("done");
  await reworded.getByRole("button", { name: "Remove" }).click();
  await page
    .getByRole("dialog", { name: /Remove/ })
    .getByRole("button", { name: "Remove" })
    .click();
  await expect.poll(async () => !!(await titled("Reworded here"))).toBe(false);

  // Nothing of a space the link doesn't show.
  const data = { name: `Private ${info.project.name}`, settings: {} };
  const hidden = (await json<{ id: string }>(await b.api.post("/api/spaces", { data }))).id;
  await give({ level: "full", spaces: [support] });
  const board = (space: string) => a.api.get(`/api/linked/${onA}/api/requests?space=${space}`);
  await expect.poll(async () => (await board(support)).status()).toBe(200);
  expect((await board(hidden)).status()).toBe(403);
  await give({ level: "full" });
  const made = await titled("Made there");
  expect((await a.api.delete(`/api/linked/${onA}/api/requests/${made?.id}`)).ok()).toBe(true);
});

test("its tasks are on the board of all spaces and on the one dropped down over its chat", async ({ page }, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/operate-boards-${name}-${info.project.name}.png` });
  const title = `Across ${info.project.name}`;
  const made = await json<{ id: string }>(await b.api.post("/api/requests", { data: { space: support, title } }));
  const status = async () => {
    const board = await json<Record<string, { id?: string; status: string }[]>>(await b.api.get("/api/requests"));
    return ["blocked", "running", "queued", "sleeping", "done"]
      .flatMap((list) => board[list] as { id?: string; status: string }[])
      .find((c) => c.id === made.id)?.status;
  };
  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/tracker`);
  const tracker = page.getByRole("region", { name: "Tracker" });
  const card = tracker.locator(".ms-card", { has: page.getByRole("button", { name: title }) });
  await expect(card).toBeVisible();
  // Marked with this one's name for the link, apart from the space's own name.
  await expect(card.getByTitle("On server")).toBeVisible();
  await expect(card.getByTitle("Support")).toBeVisible();
  await card.scrollIntoViewIfNeeded();
  await shot("all");
  await card.getByRole("button", { name: title }).click();
  const details = page.getByRole("dialog", { name: title });
  await expect(details.getByRole("button", { name: "Open chat" })).toBeVisible();
  await details.getByRole("button", { name: "Edit" }).click();
  const edit = page.getByRole("dialog", { name: "Edit card" });
  await edit.getByRole("textbox", { name: "Name" }).fill(`${title}, reworded`);
  await edit.getByRole("button", { name: "Save" }).click();
  const reworded = page.getByRole("dialog", { name: `${title}, reworded` });
  await reworded.getByRole("button", { name: "Finish" }).click();
  await expect.poll(status).toBe("done");

  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await page.getByRole("button", { name: "Task board" }).click();
  const drop = page.getByRole("region", { name: "Task board" });
  // What's done is a sliver on a phone until it's tapped.
  if (info.project.name === "phone") await drop.getByRole("button", { name: /^Done/ }).click();
  await expect(drop.getByRole("button", { name: `${title}, reworded` })).toBeVisible();
  await shot("drop");
  await page.getByRole("button", { name: "Task board" }).click();
  await expect(drop).toHaveCount(0);

  // A space the link doesn't show has none of it there.
  await give({ level: "full", spaces: [] });
  await expect
    .poll(async () => JSON.stringify(await (await a.api.get(`/api/linked/${onA}/api/requests/all`)).json()), {
      timeout: 30_000,
    })
    .not.toContain(title);
  await give({ level: "full" });
  expect((await b.api.delete(`/api/requests/${made.id}`)).ok()).toBe(true);
});

test("linked cards: names whole, the space's tag leads to its tasks, the board starts at what's blocked there", async ({
  page,
}, info) => {
  const link = "work-laptop-in-the-downtown-office";
  const space = "Quarterly reconciliation of the overseas vendor invoices";
  const rename = async (spaceName: string, linkName: string) => {
    expect((await b.api.patch(`/api/spaces/${support}`, { data: { name: spaceName } })).ok()).toBe(true);
    expect((await a.api.patch(`/api/linked/${onA}`, { data: { name: linkName } })).ok()).toBe(true);
    await expect
      .poll(async () => JSON.stringify(await json(await a.api.get("/api/linked"))), { timeout: 30_000 })
      .toContain(spaceName);
  };
  const mark = async (needsYou: boolean) =>
    expect((await b.api.patch(`/api/spaces/${support}`, { data: { settings: { needsYou } } })).ok()).toBe(true);
  // Something of this one's own in the last column, so its board alone starts there.
  const home = (await json<{ id: string }>(await a.api.get("/api/spaces"))).id;
  const own = await json<{ id: string }>(
    await a.api.post("/api/requests", { data: { space: home, title: "Own, finished" } }),
  );
  expect((await a.api.patch(`/api/requests/${own.id}`, { data: { done: true } })).ok()).toBe(true);
  await rename(space, link);
  await mark(true);
  await logIn(page, a);
  await quietly(page);

  // The linked board comes late, after this one's has been shown.
  let release = () => {};
  let held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/requests/all*", async (route) => {
    await held;
    await route.continue();
  });
  const tracker = page.getByRole("region", { name: "Tracker" });
  const card = tracker.locator(".ms-card", { has: page.getByTitle(space, { exact: true }) });
  await page.goto(`${a.base}/tracker`);
  await expect(tracker.getByRole("button", { name: "Own, finished" })).toBeInViewport();
  release();
  await expect(card).toBeInViewport();
  const whole = async (within: Locator) =>
    expect(await within.locator(".ms-machine-name").evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThan(1);
  await whole(card);
  await page.screenshot({ path: `test-results/shots/operate-long-card-${info.project.name}.png` });
  await card.locator("button.ms-card-title").click();
  const details = page.getByRole("dialog");
  await whole(details);
  await page.screenshot({ path: `test-results/shots/operate-long-details-${info.project.name}.png` });

  // One who has had a hand on the board isn't moved by what comes late.
  held = new Promise<void>((resolve) => (release = resolve));
  await page.reload();
  const board = tracker.locator(".ms-board");
  await expect(tracker.getByRole("button", { name: "Own, finished" })).toBeInViewport();
  await board.dispatchEvent("pointerdown");
  release();
  await expect(card).toHaveCount(1);
  // What was in view stays; where the columns all fit, the linked one is in view with it.
  await expect(tracker.getByRole("button", { name: "Own, finished" })).toBeInViewport();
  if (info.project.name === "phone") await expect(card).not.toBeInViewport();

  await card.getByRole("link", { name: space }).click();
  await expect(page).toHaveURL(`${a.base}/linked/${onA}/${support}/tracker`);
  await expect(page.getByRole("tab", { name: "Tasks" })).toHaveAttribute("aria-selected", "true");
  // Another tab picked leaves that address, so a reload stays on it.
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(page).toHaveURL(`${a.base}/linked/${onA}/${support}`);

  await mark(false);
  await rename("Support", "server");
  expect((await a.api.delete(`/api/requests/${own.id}`)).ok()).toBe(true);
});

test("removing the link there says which schedules written from here stay", async ({ page }, info) => {
  await logIn(page, b);
  await quietly(page);
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "laptop" }).click();
  await page
    .locator(".ms-admin-section")
    .getByRole("button", { name: /Remove/ })
    .click();
  await expect(page.getByText(/Schedules made from laptop stay: “Ask”, “Heartbeat”\./)).toBeVisible();
  await page.screenshot({ path: `test-results/shots/operate-remove-${info.project.name}.png` });
});

test("with the other side off a message waits, and arrives once it's back", async ({ page }) => {
  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible();
  // A file open for writing, to type into while the other side is off.
  await page.getByRole("tab", { name: "Files" }).click();
  await page.getByRole("radiogroup", { name: "Files" }).getByText("All").click();
  await page.getByRole("button", { name: "a.txt", exact: true }).click();
  const code = page.locator(".ms-code .ProseMirror, .ms-code .cm-content").first();
  await expect(code).toBeVisible();
  await b.stop();
  await code.click();
  await page.keyboard.type("kept ");
  await expect(page.getByText(/Not saved/)).toBeVisible({ timeout: 30_000 });
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(page.getByText("server can't be reached", { exact: true }).filter({ visible: true })).toBeVisible({
    timeout: 30_000,
  });
  await say(page, "are you there");
  await expect(page.getByText("Waiting for the connection")).toBeVisible();
  // The tabs stay, to get back to Files and what's being written there.
  await page.getByRole("tab", { name: "Files" }).click();
  await page.getByRole("tab", { name: "Chat" }).click();
  await expect(page.getByText("Waiting for the connection")).toBeVisible();
  await page.screenshot({ path: `test-results/shots/operate-off-${test.info().project.name}.png` });
  await b.start();
  await expect(page.getByText("Waiting for the connection")).toHaveCount(0, { timeout: 60_000 });
  await expect(page.getByText("echo: are you there")).toBeVisible({ timeout: 30_000 });
  // Saved by itself, with nothing more typed.
  await expect.poll(() => readFileSync(join(at, "a.txt"), "utf8"), { timeout: 30_000 }).toContain("kept ");
});

test("taken back there, nothing can be operated again", async () => {
  await give({});
  await expect.poll(operates, { timeout: 30_000 }).toBe(false);
  expect((await a.api.get(api("/agent"))).status()).toBe(403);
});

/**
 * A space of B's on a machine of its own, whose client holds its terminals: real shells, without herdr-core, which not
 * every machine that runs these has.
 */
async function boxSpace() {
  const box = fakeBox(join(ports, "box"), join(ports, "box-home"));
  const work = join(box.home, "work");
  mkdirSync(box.dir, { recursive: true });
  mkdirSync(work, { recursive: true });
  saveClientConfig(box.dir, { folders: [work], terminals: true });
  const env = {
    ...b.env,
    HOME: box.home,
    XDG_CONFIG_HOME: join(box.home, ".config"),
    CLAUDE_CONFIG_DIR: join(box.home, ".claude"),
    MEATSPACE_CLIENT_DIR: box.dir,
  };
  // Node itself, not tsx's wrapper, so that stopping it leaves nothing running.
  const args = ["--import", "tsx", "server/src/client/main.ts", "run"];
  client = spawn(process.execPath, args, { cwd: root, env, stdio: "ignore" });
  const host = { client: true, prefix: box.prefix, level: "full" };
  expect((await b.api.put("/api/hosts/box", { data: host })).ok()).toBe(true);
  const data = { name: "Shells", settings: { host: "box", folder: { kind: "existing", path: work } } };
  let id = "";
  await expect
    .poll(async () => {
      const res = await b.api.post("/api/spaces", { data });
      if (res.ok()) id = ((await res.json()) as { id: string }).id;
      return res.ok();
    })
    .toBe(true);
  return { id, work };
}

type Shell = { id: string; name: string; spaceId: string };
const shellsOnB = async () => json<Shell[]>(await b.api.get("/api/terminals"));

/** Waits for the open terminal's screen to show `text`, which may wrap on a narrow one. */
const prints = (page: Page, text: string) =>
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

test("its terminals are operated once switched on there, and those opened from here end with that", async ({
  page,
}, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/operate-${name}-${info.project.name}.png` });
  const { id, work } = await boxSpace();
  await json<Shell>(await b.api.post("/api/terminals", { data: { spaceId: id, name: "theirs" } }));
  // Full access alone opens none.
  await give({ level: "full" });
  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/linked/${onA}/${id}`);
  await page.getByRole("tab", { name: "Terminals" }).click();
  await expect(page.getByText(/doesn't let this one open terminals/)).toBeVisible({ timeout: 30_000 });
  await shot("terminals-off");

  await logIn(page, b);
  await quietly(page);
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "laptop" }).click();
  const open = page.getByRole("switch", { name: /Let laptop open terminals here/ });
  await expect(open).not.toBeChecked();
  await open.click();
  await shot("terminals-switch");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  const asked = page.getByRole("dialog", { name: "Let laptop open terminals here?" });
  await expect(asked).toBeVisible();
  await shot("terminals-confirm");
  await asked.getByRole("button", { name: "Allow terminals" }).click();
  await expect(save).toBeDisabled();

  await logIn(page, a);
  await page.goto(`${a.base}/linked/${onA}/${id}`);
  await page.getByRole("tab", { name: "Terminals" }).click();
  const strip = page.getByRole("tablist", { name: "Terminals" });
  await expect(strip.getByRole("tab", { name: "theirs" })).toBeVisible();

  await page.getByRole("button", { name: "New terminal" }).click();
  await expect(strip.getByRole("tab")).toHaveCount(2);
  await run(page, "pwd");
  await prints(page, work);
  // Typed here, run there.
  await run(page, "echo from''here");
  await prints(page, "fromhere");
  await shot("terminal");
  await strip.getByRole("button", { name: "Rename" }).click();
  const rename = page.getByRole("dialog", { name: "Rename terminal" });
  await rename.getByLabel("Name").fill("mine");
  await rename.getByRole("button", { name: "Rename" }).click();
  await expect(strip.getByRole("tab", { name: "mine" })).toBeVisible();

  // Its screen is painted again for another view.
  await page.reload();
  await page.getByRole("tab", { name: "Terminals" }).click();
  await strip.getByRole("tab", { name: "mine" }).click();
  await prints(page, "fromhere");
  // The program ends: said here.
  await strip.getByRole("button", { name: "Close" }).click();
  await expect(strip.getByRole("tab")).toHaveCount(1);
  // One made there stays meanwhile: without herdr-core, a list with no terminal at all is refused.
  const kept = await json<Shell>(await b.api.post("/api/terminals", { data: { spaceId: id, name: "kept" } }));
  await run(page, "exit");
  await expect(strip.getByRole("tab", { name: "theirs" })).toHaveCount(0, { timeout: 15_000 });
  await expect(strip.getByRole("tab", { name: "kept" })).toBeVisible();

  await page.getByRole("button", { name: "New terminal" }).click();
  await expect.poll(async () => (await shellsOnB()).length).toBe(2);
  await run(page, "echo still''there");
  await prints(page, "stillthere");

  await give({ level: "full", terminals: false });
  await expect.poll(async () => (await shellsOnB()).map((t) => t.id), { timeout: 15_000 }).toEqual([kept.id]);
  await expect(page.getByText(/doesn't let this one open terminals/)).toBeVisible({ timeout: 30_000 });
  await shot("terminal-access-ended");
  expect((await a.api.get(`/api/linked/${onA}/api/terminals`)).status()).toBe(403);
});
