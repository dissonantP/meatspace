// Two Meatspaces on this machine (see linked-servers.ts): A dials B, and B gives A full access.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { json, linkNamed, linkUp, logIn, type Server, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

let a: Server;
let b: Server;
let support: string;
let onA: string;
let onB: string;
/** The folder of the space Support, on B. */
let at: string;

const gives = { spaces: "all", level: "chat-only", items: [], account: false };
const give = async (more: object) =>
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { gives: { ...gives, ...more } } })).ok()).toBe(true);
const api = (path: string) => `/api/linked/${onA}/api/spaces/${support}${path}`;
const operates = async () => (await json<{ operate: boolean }[]>(await a.api.get("/api/linked")))[0]?.operate;

/** Writes to the space of B from A's App. */
async function say(page: Page, text: string) {
  const box = page.getByRole("textbox", { name: "Message" });
  await box.fill(text);
  await page.getByRole("button", { name: "Send" }).click();
}

/** A new server's notifications reach nobody, and the pop-up saying so covers the tabs on a phone. */
const quietly = (page: Page) =>
  page.addInitScript(() =>
    localStorage.setItem("meatspace.popped", JSON.stringify({ notifications: ["device", Date.now()] })),
  );

test.beforeAll(async () => {
  const port = 8760 + 10 * PROJECTS.indexOf(test.info().project.name);
  const folder = join(tmpdir(), `meatspace-e2e-operate-${port}`);
  rmSync(folder, { recursive: true, force: true });
  at = join(folder, "support");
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
  const dialog = page.getByRole("dialog", { name: "laptop" });
  await dialog.getByRole("radio", { name: /^Full access/ }).check();
  await shot("settings");
  await dialog.getByRole("button", { name: "Save" }).click();
  const asked = page.getByRole("dialog", { name: "Give laptop full access?" });
  await expect(asked).toBeVisible();
  await shot("confirm");
  await asked.getByRole("button", { name: "Give full access" }).click();
  await expect.poll(operates, { timeout: 30_000 }).toBe(true);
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
  await expect(page.getByText(/Not sent/)).toHaveCount(0);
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
