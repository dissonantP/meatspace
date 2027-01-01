// The Site of a linked Meatspace's space (task 535): two Meatspaces on this machine (see linked-servers.ts), A dials B,
// and in front of B a proxy with https and a sign-in of its own, which lets the Sites' path through or not.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as forward, type IncomingMessage, type ServerResponse } from "node:http";
import { createServer, type Server as HttpsServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";
import { json, linkNamed, linkUp, logIn, password, type Server, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);
// The proxy's certificate is its own. Its names aren't this machine's own, which Meatspace wouldn't tell another.
test.use({
  ignoreHTTPSErrors: true,
  launchOptions: { args: ["--host-resolver-rules=MAP *.test 127.0.0.1"] },
});

let a: Server;
let b: Server;
let support: string;
let onA: string;
let onB: string;
let proxy: HttpsServer;
let address: string;
/** Whether the proxy lets the Sites' path through without its sign-in. */
let through = false;
/** Support's folder, on B. */
let at: string;

const gives = { spaces: "all", level: "full", items: [], account: false, loosestMode: "auto", terminals: false };
const give = async (more: object) =>
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { gives: { ...gives, ...more } } })).ok()).toBe(true);

const PAGE = `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="stylesheet" href="style.css"></head><body>
<h1>The linked Site</h1>
<p id="kept"></p>
<button id="tell">Tell the agent</button> <button id="run">Run</button>
<p id="said"></p><p id="apart"></p>
<script>
const say = (text) => (document.getElementById("said").textContent = text);
const visits = Number(localStorage.getItem("visits") ?? 0) + 1;
localStorage.setItem("visits", String(visits));
document.getElementById("kept").textContent = "visit " + visits;
let reach = "apart";
try { reach = parent.document.title ? "the App is reached" : reach; } catch {}
document.getElementById("apart").textContent = reach + ", cookies: " + JSON.stringify(document.cookie);
document.getElementById("tell").onclick = () =>
  fetch("handlers/note", { method: "POST", body: "clicked in the Site" }).then((r) => say("told " + r.status), () => say("not told"));
document.getElementById("run").onclick = () =>
  fetch("commands/hello", { method: "POST" }).then((r) => r.text()).then(say);
</script></body></html>`;

/** A login proxy as a simple one is: only who has signed in there gets through, but for what it's told to let by. */
function signIn(folder: string, port: number, to: number): Promise<HttpsServer> {
  const [key, cert] = [join(folder, "key.pem"), join(folder, "cert.pem")];
  const args = ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=127.0.0.1"];
  execFileSync("openssl", [...args, "-keyout", key, "-out", cert], { stdio: "ignore" });
  const pass = (req: IncomingMessage, res: ServerResponse) => {
    const let_ = (through && req.url?.startsWith("/linked-site/")) || req.headers.cookie?.includes("proxy=in");
    if (!let_) return res.writeHead(401, { "content-type": "text/html" }).end("<h1>Sign in to the proxy</h1>");
    const on = forward({ port: to, path: req.url, method: req.method, headers: req.headers }, (there) => {
      res.writeHead(there.statusCode ?? 502, there.headers);
      there.pipe(res);
    });
    on.on("error", () => res.destroy());
    req.pipe(on);
  };
  const server = createServer({ key: readFileSync(key), cert: readFileSync(cert) }, pass);
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(server)));
}

test.beforeAll(async () => {
  const port = 8660 + 10 * PROJECTS.indexOf(test.info().project.name);
  const folder = join(tmpdir(), `meatspace-e2e-linked-sites-${port}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  // In a folder the servers' own machine allows.
  at = join(projectsFixture, `linked-site-${port}`);
  rmSync(at, { recursive: true, force: true });
  mkdirSync(join(at, "site/handlers"), { recursive: true });
  writeFileSync(join(at, "site/index.html"), PAGE);
  writeFileSync(join(at, "site/style.css"), "h1 { color: rgb(0, 128, 0) }");
  writeFileSync(
    join(at, "site/handlers/note.js"),
    // A file rather than a message to the agent, which on this machine would be a real one.
    'export default async ({ request, files }) => { await files.write("told.txt", await request.text()); };',
  );
  writeFileSync(join(at, "site/commands.json"), JSON.stringify({ hello: { run: ["echo", "hello from there"] } }));
  a = await started(port);
  b = await started(port + 1);
  proxy = await signIn(folder, port + 2, port + 1);
  address = `https://meatspace.test:${port + 2}`;
  // On B's own machine, which is what B serves Sites of. No agent is started there.
  const data = { name: "Support", settings: { folder: { kind: "existing", path: at } } };
  support = (await json<{ id: string }>(await b.api.post("/api/spaces", { data }))).id;
  expect((await b.api.post(`/api/spaces/${support}/site`, { data: { folder: "site" } })).ok()).toBe(true);
  await linkUp(folder, a, b, "server", "laptop");
  onA = (await linkNamed(a, "server")).id;
  onB = (await linkNamed(b, "laptop")).id;
});

test.afterAll(async () => {
  proxy?.closeAllConnections();
  proxy?.close();
  await a?.stop();
  await b?.stop();
});

const frameOf = (page: Page) => page.frameLocator("iframe[title='Support site']");
const openTab = async (page: Page) => {
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await page.getByRole("tab", { name: "Site" }).click();
};
const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/shots/linked-site-${name}-${test.info().project.name}.png` });

const saidTo = async () =>
  (await json<{ saidAddress?: string | null }[]>(await a.api.get("/api/linked")))[0]?.saidAddress;

/** B's user signs in to it in their browser, past the proxy's own sign-in, at `at`. */
async function signInThere(page: Page, at: string) {
  await page.context().addCookies([{ name: "proxy", value: "in", url: at }]);
  await page.goto(at);
  await page.getByLabel("Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("button", { name: /Toggle spaces sidebar/ })).toBeVisible();
}

test("a Meatspace that hasn't been reached over https says so, here and in the link's settings", async ({ page }) => {
  await give({});
  await expect.poll(async () => (await linkNamed(a, "server")).spaces.length, { timeout: 30_000 }).toBeGreaterThan(0);
  await logIn(page, a);
  await openTab(page);
  await expect(
    page.getByText("server hasn't said an https address for its Sites. See Admin › Links › server."),
  ).toBeVisible();
  await expect(page.locator("iframe[title='Support site']")).toHaveCount(0);
  await shot(page, "no-address");
  await page.getByRole("link", { name: "Admin › Links › server" }).click();
  await expect(page.getByText("server hasn't been reached over https")).toBeVisible();
});

test("its user signing in over https is enough: the link gets the address, with nothing typed", async ({ page }) => {
  await signInThere(page, address);
  await expect.poll(saidTo, { timeout: 30_000 }).toBe(address);
  await logIn(page, a);
  await page.goto(`${a.base}/admin/links/server`);
  const box = page.getByRole("textbox", { name: "Address for server's Sites" });
  await expect(box).toHaveValue("");
  await expect(box).toHaveAttribute("placeholder", address);
  await expect(page.getByText(`server says it's at ${address}`)).toBeVisible();
  await box.scrollIntoViewIfNeeded();
  await shot(page, "address");
});

test("a typed address wins, an emptied one leaves what's said, and a new one follows a sign-in", async ({ page }) => {
  await logIn(page, a);
  await page.goto(`${a.base}/admin/links/server`);
  const box = page.getByRole("textbox", { name: "Address for server's Sites" });
  const save = page.getByRole("button", { name: "Save", exact: true });
  await box.fill("http://127.0.0.1:1");
  await expect(page.getByText("Enter an https address without a path.")).toBeVisible();
  await expect(save).toBeDisabled();
  await box.fill("https://typed.test/");
  await save.click();
  const typed = async () => (await json<{ sitesAddress?: string }[]>(await a.api.get("/api/linked")))[0]?.sitesAddress;
  await expect.poll(typed).toBe("https://typed.test");

  const moved = address.replace("meatspace.test", "moved.test");
  await page.context().clearCookies();
  await signInThere(page, moved);
  await expect.poll(saidTo, { timeout: 30_000 }).toBe(moved);
  expect(await typed()).toBe("https://typed.test");
  await page.context().clearCookies();
  await signInThere(page, address);
  await expect.poll(saidTo, { timeout: 30_000 }).toBe(address);

  await logIn(page, a);
  await page.goto(`${a.base}/admin/links/server`);
  await box.fill("");
  await save.click();
  await expect.poll(typed).toBeUndefined();
});

test("behind a sign-in that doesn't let the path through, the tab says what to check", async ({ page }) => {
  through = false;
  await logIn(page, a);
  await openTab(page);
  await expect(page.getByText(`Can't load the Site from ${address}`)).toBeVisible();
  await expect(page.getByText("lets /linked-site/ through")).toBeVisible();
  await expect(page.locator("iframe[title='Support site']")).toHaveCount(0);
  await shot(page, "blocked");
  through = true;
  await page.getByRole("button", { name: "Retry" }).click();
  await expect(frameOf(page).getByRole("heading", { name: "The linked Site" })).toBeVisible();
});

test("let through, the Site works from there, apart from the App", async ({ page, context }) => {
  through = true;
  await logIn(page, a);
  const asked: string[] = [];
  page.on("request", (r) => asked.push(r.url()));
  await openTab(page);
  const site = frameOf(page);
  await expect(site.getByRole("heading", { name: "The linked Site" })).toHaveCSS("color", "rgb(0, 128, 0)");
  await expect(site.locator("#apart")).toHaveText('apart, cookies: ""');
  const visit = await site.locator("#kept").textContent();
  await shot(page, "open");
  // Nothing of it is served by this installation.
  expect(asked.filter((url) => url.startsWith(a.base) && url.includes("/linked-site/"))).toEqual([]);
  await site.getByRole("button", { name: "Run" }).click();
  await expect(site.locator("#said")).toContainText("hello from there");
  await site.getByRole("button", { name: "Tell the agent" }).click();
  await expect(site.locator("#said")).toHaveText("told 204");

  expect(readFileSync(join(at, "told.txt"), "utf8")).toBe("clicked in the Site");

  // Behind another tab it's kept; Home opens it anew, with what it kept in storage.
  await page.getByRole("tab", { name: "Chat" }).click();
  await page.getByRole("tab", { name: "Site" }).click();
  await expect(site.locator("#said")).toHaveText("told 204");
  await page.locator(".ms-site-bar").getByRole("button", { name: "Home" }).click();
  await expect(site.locator("#kept")).toHaveText(`visit ${Number(visit?.split(" ")[1]) + 1}`);

  const [full] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("button", { name: "Open the first page full screen" }).click(),
  ]);
  await expect(full.getByRole("heading", { name: "The linked Site" })).toBeVisible();
  expect(full.url().startsWith(`${address}/linked-site/`)).toBe(true);
  expect(await full.evaluate(() => window.opener)).toBeNull();
  await full.close();
});

test("below full access the address ends at once, and the tab goes", async ({ page, context }) => {
  through = true;
  await logIn(page, a);
  await openTab(page);
  await expect(frameOf(page).getByRole("heading", { name: "The linked Site" })).toBeVisible();
  const src = (await page.locator("iframe[title='Support site']").getAttribute("src")) as string;
  const there = await context.newPage();
  expect((await there.goto(src))?.status()).toBe(200);
  await give({ level: "chat-only" });
  expect((await there.goto(src))?.status()).toBe(403);
  await expect(page.getByRole("tab", { name: "Site" })).toHaveCount(0, { timeout: 30_000 });
  await give({});
  expect((await there.goto(src))?.status()).toBe(403);
});

test("turned off on the asking side, the frame goes and the address stops being answered", async ({
  page,
  context,
}) => {
  through = true;
  await logIn(page, a);
  await openTab(page);
  await expect(frameOf(page).getByRole("heading", { name: "The linked Site" })).toBeVisible();
  const src = (await page.locator("iframe[title='Support site']").getAttribute("src")) as string;
  const there = await context.newPage();
  expect((await there.goto(src))?.status()).toBe(200);
  const turn = async (on: boolean) =>
    expect((await a.api.patch(`/api/linked/${onA}`, { data: { on } })).ok()).toBe(true);
  await turn(false);
  await expect(page.locator("iframe[title='Support site']")).toHaveCount(0, { timeout: 30_000 });
  await shot(page, "off");
  await expect(async () => expect((await there.goto(src))?.status()).toBe(403)).toPass({ timeout: 30_000 });
  await turn(true);
  await expect(frameOf(page).getByRole("heading", { name: "The linked Site" })).toBeVisible({ timeout: 60_000 });
});
