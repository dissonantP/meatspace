// Three Meatspaces on this machine, each with a home, runtime folder, config and port of its own, with links of their
// own between them: A and C dial B, a local command standing in for SSH. The command runs what B's authorized_keys line
// would, so that everything but SSH itself is what runs for real.
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type APIRequestContext, expect, type Page, request, test } from "@playwright/test";
import { ownServer } from "./own-server";

const root = join(import.meta.dirname, "..");
const PROJECTS = ["phone", "tablet", "laptop", "wide"];
const password = "long enough to pass";

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

type Server = ReturnType<typeof ownServer> & { api: APIRequestContext };
let a: Server;
let b: Server;
let c: Server;
let folder: string;
/** B's space "Support", and A's space "Meatspace". */
let support: string;
let ours: string;
/** A's and B's ids of the link between them. */
let onA: string;
let onB: string;

/** The file the stand-in for SSH runs, once B has said what serves the link; and the file that takes it down. */
const wrapper = (name: string) => join(folder, `${name}.sh`);
const serveFile = (name: string) => join(folder, `${name}.serve`);
const downFile = (name: string) => join(folder, `${name}.down`);

async function started(port: number): Promise<Server> {
  const server = ownServer(port, { home: true, level: "full" });
  server.logIn();
  await server.start();
  const token = new URL(server.setupLink() as string).searchParams.get("setup");
  const api = await request.newContext({ baseURL: server.base });
  expect((await api.post("/api/setup/password", { data: { token, password } })).ok()).toBe(true);
  // Its first run is done.
  await api.post("/api/setup/done", { data: {} }).catch(() => undefined);
  // Its first run, so the App opens on its pages.
  expect((await api.post("/api/setup/finish")).ok()).toBe(true);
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

type Link = {
  id: string;
  name: string;
  reachable: boolean;
  command?: string[];
  key?: string;
  spaces: { name: string }[];
};
const linksOf = async (server: Server) => json<Link[]>(await server.api.get("/api/linked"));
const linkNamed = async (server: Server, name: string) => (await linksOf(server)).find((l) => l.name === name) as Link;

/** Makes the stand-in for SSH run what serves B's link `id`. */
function serves(name: string, command: string[]) {
  const [, , socket, id] = command;
  const run = `exec ${root}/node_modules/.bin/tsx ${root}/server/src/linked/serve.ts ${socket} ${id}`;
  writeFileSync(serveFile(name), run);
}

/** A link from `dialer` to `acceptor` made through the API, as the App would. */
async function linkUp(dialer: Server, acceptor: Server, name: string, there: string) {
  writeFileSync(
    wrapper(name),
    `[ -e ${downFile(name)} ] && exit 1\n[ -e ${serveFile(name)} ] || exit 1\n. ${serveFile(name)}\n`,
  );
  const dialled = await json<Link>(
    await dialer.api.post("/api/linked", { data: { kind: "dial", name, command: ["sh", wrapper(name)] } }),
  );
  const accepted = await json<Link>(
    await acceptor.api.post("/api/linked", { data: { kind: "accept", name: there, key: dialled.key } }),
  );
  serves(name, accepted.command as string[]);
  return { dialled, accepted };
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
  await add.getByLabel("Name").fill("server");
  await add.getByLabel("Command that reaches it").fill(`sh ${wrapper("server")}`);
  await shot("add-dial");
  await add.getByRole("button", { name: "Add", exact: true }).click();
  const dialled = page.getByRole("dialog", { name: "server" });
  await expect(dialled.getByText("Key for Add link")).toBeVisible();
  await shot("dial-waiting");
  const key = (await linkNamed(a, "server")).key as string;
  expect(key).toMatch(/^ssh-ed25519 /);
  onA = (await linkNamed(a, "server")).id;

  await logIn(page, b);
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "Add link" }).click();
  await add.getByRole("radio", { name: "It reaches this machine" }).check();
  await add.getByLabel("Name").fill("laptop");
  await add.getByLabel("Its key").fill(key);
  await shot("add-accept");
  await add.getByRole("button", { name: "Add", exact: true }).click();
  const accepted = page.getByRole("dialog", { name: "laptop" });
  await expect(accepted.getByText("Line for ~/.ssh/authorized_keys")).toBeVisible();
  await expect(accepted.getByText(/restrict,command=/)).toBeVisible();
  await shot("accept-line");
  const theirs = await linkNamed(b, "laptop");
  onB = theirs.id;
  serves("server", theirs.command as string[]);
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
  const dialog = page.getByRole("dialog", { name: "laptop" });
  await dialog.getByRole("switch", { name: /See and chat/ }).check();
  await dialog.getByRole("switch", { name: "Support" }).check();
  await shot("settings");
  await dialog.getByRole("button", { name: "Save" }).click();
  // Letting its user write here is asked about first.
  await page.getByRole("button", { name: "Let it write as you" }).click();
  await expect(dialog).toBeHidden();
  // A shares "Meatspace" with B's agents the same way.
  expect(
    (
      await a.api.patch(`/api/linked/${onA}`, { data: { gives: { user: false, spaces: [ours], level: "chat-only" } } })
    ).status(),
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
  await page.getByRole("textbox", { name: "Message Support" }).fill("written in the App");
  await page.getByRole("button", { name: "Send" }).click();
  await expect(page.getByText("written in the App").first()).toBeVisible();
  await expect.poll(async () => (await chatOfSupport()).items.at(-1)?.kind, { timeout: 30_000 }).toBe("agent");
  await page.screenshot({ path: `test-results/shots/links-chat-${info.project.name}.png` });

  await say(mcp(`linked:${onB}:${ours}`, "please improve the thing"));
  await expect.poll(() => heard(a, ours), { timeout: 30_000 }).toContain("please improve the thing");
  expect(await heard(a, ours)).toContain("don't run commands, change files");
  const reply = new RegExp(`reply:${onA}:[0-9a-f-]{36}`).exec(await heard(a, ours))?.[0] as string;
  await prompt(a, ours, mcp(reply, "done, have a look"));
  await expect.poll(() => heard(b, support), { timeout: 30_000 }).toContain("done, have a look");
});

test("a second link to B keeps its words to itself", async () => {
  const theirs = await space(c, "Third");
  await prompt(c, theirs, "hi");
  const { dialled, accepted } = await linkUp(c, b, "from-c", "third");
  const gives = { user: false, spaces: [support], level: "chat-only" };
  expect((await b.api.patch(`/api/linked/${accepted.id}`, { data: { gives } })).status()).toBe(204);
  await expect.poll(async () => (await linkNamed(c, "from-c")).reachable, { timeout: 30_000 }).toBe(true);
  // C's agent learns of Support, then writes there.
  await expect
    .poll(
      async () => {
        await prompt(c, theirs, mcp(`linked:${dialled.id}:${support}`, "secret of the third"));
        return heard(b, support);
      },
      { timeout: 30_000, intervals: [2000] },
    )
    .toContain("secret of the third");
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

test("removing a link says what goes, and ends it on the side that did", async ({ page }, info) => {
  await logIn(page, b);
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "laptop" }).click();
  await page.getByRole("dialog", { name: "laptop" }).getByRole("button", { name: "Remove" }).click();
  const confirm = page.getByRole("dialog", { name: "Remove laptop?" });
  await expect(confirm).toContainText("Messages already in chats stay.");
  await page.screenshot({ path: `test-results/shots/links-remove-${info.project.name}.png` });
  await confirm.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByRole("button", { name: "laptop" })).toBeHidden();
  await expect.poll(async () => (await linkNamed(a, "server")).reachable, { timeout: 30_000 }).toBe(false);
});

async function logIn(page: Page, server: Server) {
  await page.context().clearCookies();
  const res = await page.request.post(`${server.base}/api/login`, { data: { password } });
  expect(res.ok()).toBe(true);
}
