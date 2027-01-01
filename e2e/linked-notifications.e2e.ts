// Notifications of a linked Meatspace's spaces (task 535). Two Meatspaces on this machine (see linked-servers.ts): A
// dials B, and B shows A one space. What A sends to Pushover is kept in a file instead of going out.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
let sentTo: string;

type Alert = { title: string; message: string; url?: string };
const alerts = (): Alert[] =>
  existsSync(sentTo)
    ? readFileSync(sentTo, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Alert)
    : [];
const forget = () => rmSync(sentTo, { force: true });
/** Longer than a sync takes, for what mustn't come. */
const aWhile = () => new Promise((resolve) => setTimeout(resolve, 8000));

/** A turn of B's user in the space, which ends with new updates; `tool` asks for a permission instead. */
const prompt = async (text: string) =>
  expect
    .poll(async () => (await b.api.post(`/api/spaces/${support}/agent/prompt`, { data: { text } })).status(), {
      timeout: 30_000,
    })
    .toBe(202);
const updated = () => ({
  title: "server: Support",
  message: "has new updates",
  url: `${a.base}/linked/${onA}/${support}`,
});

/** A new server's notifications reach nobody, and the pop-up saying so takes a row on a phone. */
const quietly = (page: Page) =>
  page.addInitScript(() =>
    localStorage.setItem("meatspace.popped", JSON.stringify({ notifications: ["device", Date.now()] })),
  );

test.beforeAll(async () => {
  const port = 8650 + 10 * PROJECTS.indexOf(test.info().project.name);
  const folder = join(tmpdir(), `meatspace-e2e-linked-alerts-${port}`);
  rmSync(folder, { recursive: true, force: true });
  const at = join(folder, "support");
  mkdirSync(join(at, ".git"), { recursive: true });
  sentTo = join(folder, "pushover.jsonl");
  const instead = join(folder, "pushover.mjs");
  writeFileSync(
    instead,
    `import { appendFileSync } from "node:fs";
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://api.pushover.net/")) return real(url, init);
  const { title, message, url: to } = Object.fromEntries(init.body);
  appendFileSync(${JSON.stringify(sentTo)}, JSON.stringify({ title, message, url: to }) + "\\n");
  return new Response("{}");
};
`,
  );
  const options = process.env.NODE_OPTIONS;
  process.env.NODE_OPTIONS = `${options ?? ""} --import ${instead}`;
  try {
    a = await started(port);
  } finally {
    if (options === undefined) delete process.env.NODE_OPTIONS;
    else process.env.NODE_OPTIONS = options;
  }
  b = await started(port + 1);
  const settings = { notifier: "pushover", pushover: { userKey: "user", appToken: "token" } };
  // The origin is what an alert's link starts with.
  await json(await a.api.patch("/api/notifications", { data: settings, headers: { origin: a.base } }));
  const data = { name: "Support", settings: { host: "fake", folder: { kind: "existing", path: at } } };
  support = (await json<{ id: string }>(await b.api.post("/api/spaces", { data }))).id;
  await prompt("hi");
  await linkUp(folder, a, b, "server", "laptop");
  onA = (await linkNamed(a, "server")).id;
  const onB = (await linkNamed(b, "laptop")).id;
  const gives = { spaces: [support], level: "chat-only", items: [], account: false };
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { gives } })).ok()).toBe(true);
  await expect.poll(async () => (await linkNamed(a, "server")).spaces.length, { timeout: 30_000 }).toBe(1);
});

test.afterAll(async () => {
  await a?.stop();
  await b?.stop();
});

test("off at first: nothing of the linked spaces notifies", async () => {
  await prompt("before");
  await aWhile();
  expect(alerts()).toEqual([]);
});

test("turned on in the link's settings, a reply there notifies, marked with the link's name", async ({
  page,
}, info) => {
  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/admin/links`);
  await page.getByRole("button", { name: "server" }).click();
  const section = page.locator(".ms-admin-section");
  const toggle = section.getByRole("switch", { name: "Notify me about server's spaces" });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await section.getByRole("button", { name: "Save" }).click();
  await expect(section.getByText("Not saved yet")).toBeHidden();
  await page.screenshot({ path: `test-results/shots/linked-notify-${info.project.name}.png` });
  await page.reload();
  await expect(toggle).toBeChecked();
  // Nothing from before it was on.
  await aWhile();
  expect(alerts()).toEqual([]);
  await prompt("now");
  await expect.poll(alerts, { timeout: 30_000 }).toEqual([updated()]);
});

test("a question there notifies without its words, and the notification opens the space", async ({ page }) => {
  forget();
  await prompt("tool");
  await expect.poll(alerts, { timeout: 30_000 }).toEqual([{ ...updated(), message: "is blocked" }]);
  await logIn(page, a);
  await quietly(page);
  const url = alerts()[0]?.url as string;
  await page.goto(url);
  await expect(page.getByRole("heading", { name: "Support" })).toBeVisible();
  // A push tapped with the App open elsewhere: the service worker asks it to go there.
  await page.goto(`${a.base}/admin/links`);
  await expect(page.getByRole("button", { name: "server" })).toBeVisible();
  await page.evaluate(
    (to) => navigator.serviceWorker.dispatchEvent(new MessageEvent("message", { data: { type: "open", url: to } })),
    url,
  );
  await expect(page.getByRole("heading", { name: "Support" })).toBeVisible();
  const agent = await json<{ id: string }>(await b.api.get(`/api/spaces/${support}/agent`));
  expect((await b.api.post(`/api/agents/sessions/${agent.id}/cancel`)).ok()).toBe(true);
});

test("below full access, the reply to what was written from here notifies", async () => {
  forget();
  const data = { text: "a question from here" };
  expect((await a.api.post(`/api/linked/${onA}/spaces/${support}/messages`, { data })).ok()).toBe(true);
  await expect.poll(alerts, { timeout: 30_000 }).toEqual([updated()]);
  await aWhile();
  expect(alerts()).toHaveLength(1);
});

test("a linked space in view doesn't notify", async ({ page }) => {
  await logIn(page, a);
  await quietly(page);
  await page.goto(`${a.base}/linked/${onA}/${support}`);
  await expect(page.getByRole("heading", { name: "Support" })).toBeVisible();
  await aWhile();
  forget();
  await prompt("seen");
  await aWhile();
  expect(alerts()).toEqual([]);
});

test("with the other side off or restarted, or this one restarted, each thing notifies once", async () => {
  forget();
  await prompt("once");
  await expect.poll(alerts, { timeout: 30_000 }).toHaveLength(1);
  await b.stop();
  await aWhile();
  await b.start();
  await aWhile();
  await a.restart();
  await aWhile();
  expect(alerts()).toHaveLength(1);

  // The restarted servers' notifications go on.
  forget();
  await prompt("after");
  await expect.poll(alerts, { timeout: 60_000 }).toHaveLength(1);
});

test("the link's settings say which side needs an update, until it's level", async ({ page }, info) => {
  // Kept as this side last heard it, with the other off so nothing corrects it.
  const file = join(a.config, "data", "links.json");
  const said = async (level: number) => {
    await a.stop();
    const kept = JSON.parse(readFileSync(file, "utf8"));
    kept.links[0].level = level;
    writeFileSync(file, JSON.stringify(kept));
    await a.start();
    await page.goto(`${a.base}/admin/links/server`);
  };
  await b.stop();
  await logIn(page, a);
  await said(0);
  await expect(page.getByText("server needs an update to work with this Meatspace.")).toBeVisible();
  await page.screenshot({ path: `test-results/shots/linked-behind-them-${info.project.name}.png` });
  await said(99);
  await expect(page.getByText("This Meatspace needs an update to work with server.")).toBeVisible();
  await page.screenshot({ path: `test-results/shots/linked-behind-us-${info.project.name}.png` });
  await page.getByRole("link", { name: "Update this Meatspace" }).click();
  await expect(page).toHaveURL(`${a.base}/admin/overview`);
  // Level again, it's gone.
  await b.start();
  await page.goto(`${a.base}/admin/links/server`);
  await expect(page.getByText("needs an update")).toBeHidden({ timeout: 60_000 });
});
