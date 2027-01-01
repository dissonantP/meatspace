// Two Meatspaces on this machine, each with a home, runtime folder, config and port of its own: B runs the client, A
// adds it as a machine, and the two are linked over it.
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, request, test } from "@playwright/test";
import { fakeBox } from "../server/src/machines/testing/box";
import { ownServer } from "./own-server";

const root = join(import.meta.dirname, "..");
const PROJECTS = ["phone", "tablet", "laptop", "wide"];
const password = "long enough to pass";

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

type Server = ReturnType<typeof ownServer> & { api: APIRequestContext };
let a: Server;
let b: Server;
let client: ChildProcess;
let folder: string;
/** B's space "Support", and A's space "Meatspace". */
let support: string;
let shared: string;
/** A's and B's ids of the link. */
let onA: string;
let onB: string;

type Link = { id: string; spaces: { name: string }[] };

async function started(port: number): Promise<Server> {
  const server = ownServer(port, { home: true, level: "full" });
  server.logIn();
  await server.start();
  const token = new URL(server.setupLink() as string).searchParams.get("setup");
  const api = await request.newContext({ baseURL: server.base });
  expect((await api.post("/api/setup/password", { data: { token, password } })).ok()).toBe(true);
  return { ...server, api };
}

async function json<T = never>(res: Awaited<ReturnType<APIRequestContext["get"]>>): Promise<T> {
  expect(res.ok(), `${res.url()}: ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

async function space(server: Server, name: string) {
  const at = join(folder, `${server.base.split(":").at(-1)}-${name}`);
  mkdirSync(at, { recursive: true });
  const data = { name, settings: { host: "fake", folder: { kind: "existing", path: at } } };
  return (await json<{ id: string }>(await server.api.post("/api/spaces", { data }))).id;
}

type Chat = { items: { kind: string; text: string; from?: string }[]; pending: { state: string }[] };
const linkedUrl = () => `/api/linked/${onA}/spaces/${support}`;
const chatOfSupport = async () => json<Chat>(await a.api.get(linkedUrl()));
const say = (text: string) => a.api.post(`${linkedUrl()}/messages`, { data: { text } });

/** Everything the agent of the space on A has been told and said. */
async function heard(server: Server, id: string): Promise<string> {
  const agent = await server.api.get(`/api/spaces/${id}/agent`);
  if (!agent.ok()) return "";
  const session = (await agent.json()) as { id: string } | null;
  if (!session) return "";
  const res = await server.api.get(`/api/activity/sessions/${session.id}?latest=true`);
  return JSON.stringify((await json<{ events: unknown[] }>(res)).events);
}

/** An agent on another machine can't be held to only asking: the message waits there until its user sends it on. */
async function sendOn(server: Server, id: string, text: string) {
  const queue = `/api/spaces/${id}/agent/queue`;
  let entry: string | undefined;
  await expect
    .poll(
      async () => {
        const waiting = await json<{ id: string; text: string }[]>(await server.api.get(queue));
        entry = waiting.find((e) => e.text.includes(text))?.id;
        return entry;
      },
      { timeout: 30_000 },
    )
    .toBeDefined();
  expect((await server.api.post(`${queue}/${entry}/send-now`)).ok()).toBe(true);
}

const mcp = (to: string, text: string) => `mcp message_agent ${JSON.stringify({ spaceId: to, text })}`;

test.beforeAll(async () => {
  const info = test.info();
  const port = 8600 + 10 * PROJECTS.indexOf(info.project.name);
  folder = join(tmpdir(), `meatspace-e2e-linked-${port}`);
  rmSync(folder, { recursive: true, force: true });
  a = await started(port);
  b = await started(port + 1);

  const home = join(b.dir, "home");
  const dir = join(home, ".config", "meatspace-client");
  const env = { ...b.env, MEATSPACE_CLIENT_DIR: dir, CLAUDE_CONFIG_DIR: join(home, ".claude") };
  const tsx = [join(root, "node_modules/.bin/tsx"), "server/src/client/main.ts"];
  const run = (...args: string[]) => execFileSync(tsx[0] as string, [tsx[1] as string, ...args], { cwd: root, env });
  run("setup", "--folder", home);
  run("meatspace", b.config);
  client = spawn(tsx[0] as string, [tsx[1] as string, "run"], { cwd: root, env, stdio: "ignore" });

  const box = fakeBox(dir, home);
  const host = { client: true, prefix: box.prefix, level: "full" };
  expect((await a.api.put("/api/hosts/box", { data: host })).ok()).toBe(true);
  support = await space(b, "Support");
  shared = await space(a, "Meatspace");
  // Nothing from the other Meatspace starts an agent: the space to be shared has one.
  await a.api.post(`/api/spaces/${shared}/agent/prompt`, { data: { text: "hi" } });
  await expect
    .poll(async () => (await json<Link[]>(await b.api.get("/api/linked"))).length, { timeout: 30_000 })
    .toBe(1);
  onB = (await json<Link[]>(await b.api.get("/api/linked")))[0]?.id as string;
  // A new link shows nothing until picked.
  const gives = { spaces: "all", level: "full" };
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { gives } })).status()).toBe(204);
  await expect
    .poll(async () => JSON.stringify(await json(await a.api.get("/api/linked"))), { timeout: 30_000 })
    .toContain("Support");
  onA = (await json<Link[]>(await a.api.get("/api/linked")))[0]?.id as string;
});

test.afterAll(async () => {
  client?.kill();
  await a?.stop();
  await b?.stop();
});

test("the user writes to a space there and reads the answer", async () => {
  expect((await say("hello from the other side")).status()).toBe(202);
  await expect
    .poll(async () => (await chatOfSupport()).items.map((i) => `${i.kind}: ${i.text}`), { timeout: 30_000 })
    .toEqual([expect.stringContaining("you: hello from the other side"), expect.stringContaining("agent: ")]);
  expect((await chatOfSupport()).pending).toEqual([]);
});

test("there, only a shared space can be messaged, and it hears it as from outside and can answer", async () => {
  await say(mcp(`contact:${shared}`, "too early"));
  await expect.poll(() => heard(b, support), { timeout: 30_000 }).toContain("no space");

  const gives = { spaces: [shared], level: "chat-only" };
  expect((await a.api.patch(`/api/linked/${onA}`, { data: { gives } })).status()).toBe(204);
  await say("mcp list_spaces {}");
  await expect.poll(() => heard(b, support), { timeout: 30_000 }).toContain(`linked:${onB}:${shared}`);
  await say(mcp(`contact:${shared}`, "please improve the thing"));
  await sendOn(a, shared, "please improve the thing");
  await expect.poll(() => heard(a, shared), { timeout: 30_000 }).toContain("please improve the thing");
  const told = await heard(a, shared);
  expect(told).toContain('A message from an agent of the Meatspace on the machine \\"box\\"');
  expect(told).toContain("sent it on to you");
  expect(told).toContain(`linked:${onA}:${support}`);

  // A's agent answers, and B's answers that.
  const prompt = { text: mcp(`linked:${onA}:${support}`, "done, have a look") };
  expect((await a.api.post(`/api/spaces/${shared}/agent/prompt`, { data: prompt })).ok()).toBe(true);
  await expect.poll(() => heard(b, support), { timeout: 30_000 }).toContain("done, have a look");
  const reply = new RegExp(`reply:${onB}:[0-9a-f-]{36}`).exec(await heard(b, support))?.[0] as string;
  await say(mcp(reply, "thank you, it works"));
  await sendOn(a, shared, "thank you, it works");
  await expect.poll(() => heard(a, shared), { timeout: 30_000 }).toContain("thank you, it works");
});

test("a permission card names the linked space a message goes to, not its address", async ({ page }) => {
  const parent = await space(b, `Lead ${test.info().project.name}`);
  const at = join(folder, `asker-${test.info().project.name}`);
  mkdirSync(at, { recursive: true });
  const settings = { host: "fake", folder: { kind: "existing", path: at } };
  const made = await b.api.post("/api/spaces", { data: { name: "Asker", parentId: parent, settings } });
  const { id } = await json<{ id: string }>(made);
  const link = (await json<{ name: string }[]>(await b.api.get("/api/linked")))[0]?.name;
  const address = `linked:${onB}:${shared}`;
  const prompt = { text: `allow message_agent ${JSON.stringify({ spaceId: address, text: "for you" })}` };
  expect((await b.api.post(`/api/spaces/${id}/agent/prompt`, { data: prompt })).ok()).toBe(true);
  expect((await page.request.post(`${b.base}/api/login`, { data: { password } })).ok()).toBe(true);
  // Its first run isn't done until this is pressed.
  await b.api.post("/api/setup/finish");

  await page.goto(`${b.base}/s/${id}`);
  const card = page.getByRole("region", { name: /^Permission/ });
  await expect(card).toContainText(`Send a message to Meatspace on ${link}`);
  await expect(card).not.toContainText("linked:");

  await page.goto(`${b.base}/s/${parent}`);
  const row = page.getByRole("region", { name: "Blocked subspaces" });
  await expect(row).toContainText(`Send a message to Meatspace on ${link}`);
  await expect(row).not.toContainText("linked:");
  await row.getByText("Asker").click();
  await row.getByRole("button", { name: "Deny" }).click();
  await expect(row).toHaveCount(0);
});

test("the App lists the spaces there apart, and its chat can be read and written to", async ({ page }, info) => {
  await logIn(page);
  await page.goto(`${a.base}/`);
  // Its first run isn't done until this is pressed.
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page.getByRole("button", { name: "Start" })).toBeHidden();
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await expect(page.getByRole("heading", { name: "Support" })).toBeVisible();
  await expect(page.getByText("hello from the other side").first()).toBeVisible();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("written in the App");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("written in the App").first()).toBeVisible();
  await page.screenshot({ path: `test-results/shots/linked-chat-${info.project.name}.png` });

  if (info.project.name === "phone") await page.getByRole("button", { name: /Toggle spaces sidebar/ }).click();
  const section = page.getByRole("region", { name: "Spaces on box" });
  await expect(section.getByRole("button", { name: "Support", exact: true })).toBeVisible();
  if (info.project.name === "laptop") {
    // Dragged out of there, it says it can't be done yet.
    await section
      .getByRole("button", { name: "Support", exact: true })
      .dragTo(page.getByRole("button", { name: "Meatspace", exact: true }).first());
    await expect(page.getByText("can't be done yet")).toBeVisible();
  }
  await section.getByRole("button", { name: "Spaces box gets" }).click();
  const dialog = page.getByRole("dialog", { name: "Spaces box gets" });
  await expect(dialog.getByRole("switch", { name: "Meatspace" })).toBeChecked();
  await page.screenshot({ path: `test-results/shots/linked-share-${info.project.name}.png` });

  // Below Full access a pasted file says why it isn't taken.
  const gives = (level: string) => b.api.patch(`/api/linked/${onB}`, { data: { gives: { spaces: "all", level } } });
  expect((await gives("chat-only")).status()).toBe(204);
  const box = page.getByRole("textbox", { name: "Message Support" });
  await expect(async () => {
    await page.goto(`${a.base}/linked/${onA}/${support}`);
    await expect(page.getByRole("button", { name: "Send", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Attach files" })).toHaveCount(0, { timeout: 1000 });
  }).toPass({ timeout: 30_000 });
  await box.evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(["x"], "x.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(page.getByText("need Full access")).toBeVisible();

  // A failed request says so plainly, without its address, and keeps the text.
  await page.route("**/messages", (route) => route.fulfill({ status: 500 }));
  await box.fill("never sent");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  const unsent = page.getByRole("alert").filter({ hasText: "Your message wasn’t sent." });
  await unsent.getByText("Details").click();
  await expect(unsent).toContainText("The server couldn’t do that.");
  await expect(unsent).not.toContainText("/api/");
  await expect(unsent.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(box).toHaveValue("never sent");
  await page.screenshot({ path: `test-results/shots/linked-not-sent-${info.project.name}.png` });
  await unsent.getByRole("button", { name: "Dismiss" }).click();
  await box.fill("");
  await page.unroute("**/messages");
  expect((await gives("full")).status()).toBe(204);
});

test("an option of a reply from there is picked into the box, and too long a message says why", async ({ page }) => {
  const long = await say("x".repeat(50_001));
  expect(long.status()).toBe(400);
  expect((await long.json()).error).toBe("A message can be at most 50,000 characters");

  const block =
    '```openui\nroot = Board([c])\nc = Choice("Which one?", [["Alpha","first"],["Beta","second"]], "Alpha")\n```';
  await say(`turn ${JSON.stringify([block])}`);
  await expect
    .poll(async () => JSON.stringify((await chatOfSupport()).items), { timeout: 30_000 })
    .toContain("Which one");
  await logIn(page);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  const box = page.getByRole("textbox", { name: "Message", exact: true });
  await box.fill("");
  await page.getByRole("button", { name: /Beta/ }).last().click();
  await expect(box).toHaveValue("Beta");
});

test("over a machine's client too, its spaces are operated only while it lets this one", async () => {
  const api = (path: string) => `/api/linked/${onA}/api${path}`;
  const gives = { spaces: "all", level: "full" };
  const off = { gives: { ...gives, level: "chat-only" } };
  expect((await b.api.patch(`/api/linked/${onB}`, { data: off })).status()).toBe(204);
  await expect.poll(async () => (await a.api.get(api("/spaces"))).status(), { timeout: 30_000 }).toBe(403);
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { gives } })).status()).toBe(204);
  await expect.poll(async () => (await a.api.get(api("/spaces"))).status(), { timeout: 30_000 }).toBe(200);
  expect(await (await a.api.get(api("/spaces"))).text()).toContain("Support");
  expect((await a.api.post(api(`/spaces/${support}/agent/new-conversation`))).ok()).toBe(true);
  // One that answers with nothing, which the client has to pass on and live through.
  expect((await a.api.post(api(`/spaces/${support}/agent/cancel`))).ok()).toBe(true);
  expect((await a.api.get(api("/spaces"))).status()).toBe(200);
});

async function logIn(page: Page) {
  await page.context().clearCookies();
  const res = await page.request.post(`${a.base}/api/login`, { data: { password } });
  expect(res.ok()).toBe(true);
}
