// Two linked Meatspaces on this machine (see linked-servers.ts): A dials B, and sees and writes to its spaces.
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { json, linkNamed, linkUp, password, type Server, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

let a: Server;
let b: Server;
let folder: string;
/** B's space "Support", and A's space "Meatspace". */
let support: string;
let shared: string;
/** A's and B's ids of the link. */
let onA: string;
let onB: string;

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

test.beforeAll(async () => {
  const info = test.info();
  const port = 8600 + 10 * PROJECTS.indexOf(info.project.name);
  folder = join(tmpdir(), `meatspace-e2e-linked-${port}`);
  rmSync(folder, { recursive: true, force: true });
  a = await started(port);
  b = await started(port + 1);

  mkdirSync(folder, { recursive: true });
  await linkUp(folder, a, b, "box", "laptop");
  support = await space(b, "Support");
  shared = await space(a, "Meatspace");
  // Nothing from the other Meatspace starts an agent: the space to be shared has one.
  await a.api.post(`/api/spaces/${shared}/agent/prompt`, { data: { text: "hi" } });
  onA = (await linkNamed(a, "box")).id;
  onB = (await linkNamed(b, "laptop")).id;
  // A new link shows nothing until picked.
  const full = { gives: { spaces: "all", level: "full" } };
  expect((await b.api.patch(`/api/linked/${onB}`, { data: full })).status()).toBe(204);
  const back = { gives: { spaces: [shared], level: "chat-only" } };
  expect((await a.api.patch(`/api/linked/${onA}`, { data: back })).status()).toBe(204);
  await expect.poll(async () => JSON.stringify(await linkNamed(a, "box")), { timeout: 30_000 }).toContain("Support");
  await expect
    .poll(async () => JSON.stringify(await linkNamed(b, "laptop")), { timeout: 30_000 })
    .toContain("Meatspace");
});

test.afterAll(async () => {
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

test("a permission card names the linked space a message goes to, not its address", async ({ page }) => {
  const parent = await space(b, `Lead ${test.info().project.name}`);
  const at = join(folder, `asker-${test.info().project.name}`);
  mkdirSync(at, { recursive: true });
  const settings = { host: "fake", folder: { kind: "existing", path: at } };
  const made = await b.api.post("/api/spaces", { data: { name: "Asker", parentId: parent, settings } });
  const { id } = await json<{ id: string }>(made);
  const link = "laptop";
  const address = `linked:${onB}:${shared}`;
  const prompt = { text: `allow message_agent ${JSON.stringify({ spaceId: address, text: "for you" })}` };
  expect((await b.api.post(`/api/spaces/${id}/agent/prompt`, { data: prompt })).ok()).toBe(true);
  expect((await page.request.post(`${b.base}/api/login`, { data: { password } })).ok()).toBe(true);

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

async function logIn(page: Page) {
  await page.context().clearCookies();
  const res = await page.request.post(`${a.base}/api/login`, { data: { password } });
  expect(res.ok()).toBe(true);
}
