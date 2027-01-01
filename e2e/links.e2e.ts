// Three Meatspaces on this machine, each with a home, runtime folder, config and port of its own, with links of their
// own between them: A and C dial B, a local command standing in for SSH. The command runs what B's authorized_keys line
// would, so that everything but SSH itself is what runs for real.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type APIRequestContext, expect, test } from "@playwright/test";
import { json, linkFiles, linkNamed, linkUp, logIn, password, type Server, serves, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

let a: Server;
let b: Server;
let c: Server;
let folder: string;
const wrapper = (name: string) => linkFiles(folder, name).wrapper;
const serveFile = (name: string) => linkFiles(folder, name).serve;
const downFile = (name: string) => linkFiles(folder, name).down;
/** B's space "Support", and A's space "Meatspace". */
let support: string;
let ours: string;
/** A's and B's ids of the link between them. */
let onA: string;
let onB: string;

async function space(server: Server, name: string) {
  const at = join(folder, `${server.base.split(":").at(-1)}-${name}`);
  mkdirSync(at, { recursive: true });
  const data = { name, settings: { host: "fake", folder: { kind: "existing", path: at } } };
  return (await json<{ id: string }>(await server.api.post("/api/spaces", { data }))).id;
}

/** Everything the agent of the space has been told and said. */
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
const prompt = async (server: Server, id: string, text: string) =>
  expect((await server.api.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);

type Chat = { items: { kind: string; text: string; from?: string }[]; pending: { state: string; text: string }[] };
const chatOfSupport = async () => json<Chat>(await a.api.get(`/api/linked/${onA}/spaces/${support}`));
const say = (text: string) => a.api.post(`/api/linked/${onA}/spaces/${support}/messages`, { data: { text } });
/** How often B's agent of Support was told `text`: the prompt it got, not what it said back. */
const timesToldB = async (text: string) =>
  (await heard(b, support)).split('"type":"prompt"').filter((part) => part.split('"type":"')[0]?.includes(text)).length;

test.beforeAll(async () => {
  const info = test.info();
  const port = 8700 + 10 * PROJECTS.indexOf(info.project.name);
  folder = join(tmpdir(), `meatspace-e2e-links-${port}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  a = await started(port);
  b = await started(port + 1);
  c = await started(port + 2);
  support = await space(b, "Support");
  ours = await space(a, "Meatspace");
  // Nothing from another Meatspace starts an agent.
  await prompt(a, ours, "hi");
  await prompt(b, support, "hi");
});

test.afterAll(async () => {
  await a?.stop();
  await b?.stop();
  await c?.stop();
});

test("a link is added on both sides in Admin, and connects once its line is in place", async ({ page }, info) => {
  const shot = (name: string) => page.screenshot({ path: `test-results/shots/links-${name}-${info.project.name}.png` });
  writeFileSync(
    wrapper("server"),
    `[ -e ${downFile("server")} ] && exit 1\n[ -e ${serveFile("server")} ] || exit 1\n. ${serveFile("server")}\n`,
  );
  await logIn(page, a);
  await page.goto(`${a.base}/admin/links`);
  await shot("empty");
  await page.getByRole("button", { name: "Add link" }).click();
  const add = page.getByRole("dialog", { name: "Add link" });
  await add.getByText("Other ways").click();
  await add.getByRole("radio", { name: "Reach it by another command" }).check();
  await add.getByLabel("Name").fill("server");
  await add.getByLabel("Command that reaches it").fill(`sh ${wrapper("server")}`);
  await shot("add-dial");
  await add.getByRole("button", { name: "Add", exact: true }).click();
  const dialled = page.locator(".ms-admin-section");
  await expect(dialled.getByText("This link's key")).toBeVisible();
  await shot("dial-waiting");
  const key = (await linkNamed(a, "server")).key as string;
  expect(key).toMatch(/^ssh-ed25519 /);
  onA = (await linkNamed(a, "server")).id;

  await logIn(page, b);
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "Add link" }).click();
  await add.getByText("Other ways").click();
  await add.getByRole("radio", { name: "Use a key from the other Meatspace" }).check();
  await add.getByLabel("Name").fill("laptop");
  await add.getByLabel("Its key").fill(key);
  await shot("add-accept");
  await add.getByRole("button", { name: "Add", exact: true }).click();
  const accepted = page.locator(".ms-admin-section");
  await expect(accepted.getByText("Add this line to ~/.ssh/authorized_keys")).toBeVisible();
  await expect(accepted.getByText(/restrict,command=/)).toBeVisible();
  await shot("accept-line");
  const theirs = await linkNamed(b, "laptop");
  onB = theirs.id;
  serves(folder, "server", theirs.command as string[]);
  await expect.poll(async () => (await linkNamed(a, "server")).reachable, { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await linkNamed(b, "laptop")).reachable, { timeout: 30_000 }).toBe(true);
  // Nothing is given yet.
  expect((await linkNamed(a, "server")).spaces).toEqual([]);
});

test("B lets A see and chat and message Support, in its settings", async ({ page }, info) => {
  const shot = (name: string) => page.screenshot({ path: `test-results/shots/links-${name}-${info.project.name}.png` });
  await logIn(page, b);
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "laptop" }).click();
  const dialog = page.locator(".ms-admin-section");
  // A new link shows no space until picked, at Chat only.
  await expect(dialog.getByRole("radio", { name: "Only the spaces I pick" })).toBeChecked();
  await expect(dialog.getByRole("radio", { name: /^Chat only/ })).toBeChecked();
  await dialog.getByRole("radio", { name: "All spaces from this Meatspace instance" }).check();
  await expect(dialog.getByRole("switch", { name: "Support" })).toBeHidden();
  await shot("settings-every-space");
  await dialog.getByRole("radio", { name: "Only the spaces I pick" }).check();
  // Home is the parent of them all: what's checked or unchecked there is so for everything under it.
  await dialog.getByRole("switch", { name: "local" }).check();
  await expect(dialog.getByRole("switch", { name: "Support" })).toBeChecked();
  await dialog.getByRole("switch", { name: "local" }).uncheck();
  await expect(dialog.getByRole("switch", { name: "Support" })).not.toBeChecked();
  await dialog.getByRole("switch", { name: "Support" }).check();
  // Its user writes there as this one's, which takes full access.
  await dialog.getByRole("radio", { name: /^Full access/ }).check();
  await shot("settings");
  await dialog.getByRole("button", { name: "Save" }).click();
  const asked = page.getByRole("dialog", { name: "Give laptop full access?" });
  await expect(asked).toBeVisible();
  await shot("confirm");
  await asked.getByRole("button", { name: "Give full access" }).click();
  await expect(dialog.getByRole("button", { name: "Save", exact: true })).toBeDisabled();
  // A shares "Meatspace" with B's agents the same way.
  expect(
    (await a.api.patch(`/api/linked/${onA}`, { data: { gives: { spaces: [ours], level: "chat-only" } } })).status(),
  ).toBe(204);
  await expect
    .poll(async () => (await linkNamed(a, "server")).spaces.map((s) => s.name), { timeout: 30_000 })
    .toContain("Support");
  await page.screenshot({ path: `test-results/shots/links-list-${info.project.name}.png` });
});

test("A's user chats with a space there in the App, and the agents message both ways", async ({ page }, info) => {
  await logIn(page, a);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await expect(page.getByRole("heading", { name: "Support" })).toBeVisible();
  await page.getByRole("textbox", { name: "Message", exact: true }).fill("written in the App");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("written in the App").first()).toBeVisible();
  // Its reply to this message, not to an earlier one: what's sent next must find the agent done.
  await expect
    .poll(async () => (await chatOfSupport()).items.at(-1)?.text, { timeout: 30_000 })
    .toContain("echo: written in the App");
  await page.screenshot({ path: `test-results/shots/links-chat-${info.project.name}.png` });

  await say(mcp(`linked:${onB}:${ours}`, "please improve the thing"));
  await sendOn(a, ours, "please improve the thing");
  await expect.poll(() => heard(a, ours), { timeout: 30_000 }).toContain("please improve the thing");
  expect(await heard(a, ours)).toContain("sent it on to you");
  const reply = new RegExp(`reply:${onA}:[0-9a-f-]{36}`).exec(await heard(a, ours))?.[0] as string;
  await prompt(a, ours, mcp(reply, "done, have a look"));
  await expect.poll(() => heard(b, support), { timeout: 30_000 }).toContain("done, have a look");
});

test("A finds the space there by typing its name in the sidebar's search, and opens it", async ({ page }, info) => {
  await logIn(page, a);
  await page.goto(`${a.base}/s/${ours}`);
  const search = page.getByRole("combobox", { name: "Jump to space" });
  const sidebar = page.getByRole("button", { name: /Toggle spaces sidebar/ });
  await expect(sidebar).toBeVisible();
  if (info.project.name === "phone") await sidebar.click();
  await search.fill("supp");
  const found = page.getByRole("option", { name: "Support" });
  await expect(found).toContainText("server");
  await page.screenshot({ path: `test-results/shots/links-search-${info.project.name}.png` });
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/linked/${onA}/${support}`));
  await expect(page.getByRole("heading", { name: "Support" })).toBeVisible();
});

test("a second link to B keeps its words to itself", async () => {
  const theirs = await space(c, "Third");
  await prompt(c, theirs, "hi");
  const { dialled, accepted } = await linkUp(folder, c, b, "from-c", "third");
  const gives = { spaces: [support], level: "chat-only" };
  expect((await b.api.patch(`/api/linked/${accepted.id}`, { data: { gives } })).status()).toBe(204);
  await expect.poll(async () => (await linkNamed(c, "from-c")).reachable, { timeout: 30_000 }).toBe(true);
  // C's agent learns of Support, then writes there.
  await expect
    .poll(
      async () => {
        await prompt(c, theirs, mcp(`linked:${dialled.id}:${support}`, "secret of the third"));
        return (
          (await heard(b, support)) +
          JSON.stringify(await (await b.api.get(`/api/spaces/${support}/agent/queue`)).json())
        );
      },
      { timeout: 30_000, intervals: [2000] },
    )
    .toContain("secret of the third");
  await sendOn(b, support, "secret of the third");
  await expect.poll(() => heard(b, support), { timeout: 30_000 }).toContain("secret of the third");
  await expect
    .poll(async () => (await chatOfSupport()).items.map((i) => i.text).join("\n"), { timeout: 30_000 })
    .toContain("A turn with another Meatspace");
  expect(JSON.stringify(await chatOfSupport())).not.toContain("secret of the third");
  // Both links are up at once.
  expect((await linkNamed(b, "laptop")).reachable).toBe(true);
  expect((await linkNamed(b, "third")).reachable).toBe(true);
});

test("what's sent while the other side is off waits, and arrives once when it's back", async ({ page }, info) => {
  await b.stop();
  await expect.poll(async () => (await linkNamed(a, "server")).reachable, { timeout: 30_000 }).toBe(false);
  expect((await say("written while it was off")).status()).toBe(202);
  await logIn(page, a);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await expect(page.getByText("Waiting for the connection")).toBeVisible();
  await page.screenshot({ path: `test-results/shots/links-off-${info.project.name}.png` });
  await page.goto(`${a.base}/admin/links`);
  await expect(page.getByRole("button", { name: "server" })).toBeVisible();
  await page.screenshot({ path: `test-results/shots/links-list-off-${info.project.name}.png` });
  await b.start();
  await expect.poll(() => timesToldB("written while it was off"), { timeout: 60_000 }).toBe(1);
});

test("a connection cut mid-message comes back, and the message arrives once", async () => {
  await expect.poll(async () => (await linkNamed(a, "server")).reachable, { timeout: 60_000 }).toBe(true);
  const big = `cut ${"x".repeat(45_000)} end`;
  const sending = say(big);
  // The stand-in for SSH goes down while it's on its way: its processes end with the file there.
  writeFileSync(downFile("server"), "");
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { on: false } })).status()).toBe(204);
  await sending;
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { on: true } })).status()).toBe(204);
  rmSync(downFile("server"));
  await expect.poll(() => timesToldB("cut x"), { timeout: 60_000 }).toBe(1);
  await expect.poll(async () => (await chatOfSupport()).pending, { timeout: 60_000 }).toEqual([]);
});

test("after A restarts, the link comes back by itself", async () => {
  await a.restart();
  await a.api.post("/api/login", { data: { password } });
  await expect.poll(async () => (await linkNamed(a, "server")).reachable, { timeout: 60_000 }).toBe(true);
  await say("after the restart");
  await expect.poll(() => timesToldB("after the restart"), { timeout: 30_000 }).toBe(1);
});

test("a link turned off on the other side says it may be off there", async () => {
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { on: false } })).status()).toBe(204);
  await expect
    .poll(async () => (await linkNamed(a, "server")).error, { timeout: 60_000 })
    .toBe("it closed the connection: the link may be off, removed or waiting for approval there");
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { on: true } })).status()).toBe(204);
  await expect.poll(async () => (await linkNamed(a, "server")).reachable, { timeout: 60_000 }).toBe(true);
});

test("removing a link says what goes, and ends it on the side that did", async ({ page }, info) => {
  await logIn(page, b);
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "laptop" }).click();
  await page.locator(".ms-admin-section").getByRole("button", { name: "Remove" }).click();
  const confirm = page.getByRole("dialog", { name: "Remove laptop?" });
  await expect(confirm).toContainText("Messages already in chats stay");
  await page.screenshot({ path: `test-results/shots/links-remove-${info.project.name}.png` });
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("button", { name: "laptop" })).toBeHidden();
  await expect.poll(async () => (await linkNamed(a, "server")).reachable, { timeout: 30_000 }).toBe(false);
});
