// Two Meatspaces on this machine (see linked-servers.ts): A dials B, B gives it full access, and an agent on A starts
// workers in B's tree.
import { mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { json, linkNamed, linkUp, logIn, type Server, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

let a: Server;
let b: Server;
let support: string;
let lead: string;
let onA: string;
let onB: string;

type Space = { id: string; name: string; children: Space[] };
type Card = { title?: string; on?: string; status: string; subtasks?: Card[] };
type Board = Record<"blocked" | "running" | "queued" | "sleeping" | "done", Card[]>;

const host = { host: "fake", folder: { kind: "auto" } };
const space = async (server: Server, name: string) =>
  (await json<{ id: string }>(await server.api.post("/api/spaces", { data: { name, settings: host } }))).id;
const all = (tree: Space, parentId?: string): (Space & { parentId?: string })[] => [
  { ...tree, ...(parentId && { parentId }) },
  ...tree.children.flatMap((c) => all(c, tree.id)),
];
const spaceOf = async (server: Server, name: string) =>
  all(await json<Space>(await server.api.get("/api/spaces"))).find((s) => s.name === name);
const tell = async (server: Server, id: string, text: string) =>
  expect((await server.api.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
/** Has the agent of A's space call a tool, once it's between turns. */
const call = (name: string, args: object) =>
  expect
    .poll(
      async () =>
        (
          await a.api.post(`/api/spaces/${lead}/agent/prompt`, {
            data: { text: `mcp ${name} ${JSON.stringify(args)}` },
          })
        ).status(),
      { timeout: 30_000 },
    )
    .toBe(202);
/** All that was put to the agent of a space, and all it said. */
const heard = async (server: Server, id: string) => {
  const agent = await json<{ id: string } | null>(await server.api.get(`/api/spaces/${id}/agent`));
  if (!agent) return "";
  return (await server.api.get(`/api/activity/sessions/${agent.id}`)).text();
};
const parts = async () => {
  const board = await json<Board>(await a.api.get(`/api/requests?space=${lead}`));
  return [...board.blocked, ...board.running, ...board.queued, ...board.sleeping, ...board.done].flatMap(
    (c) => c.subtasks ?? [],
  );
};
const start = (name: string, task: string) =>
  call("start_worker", { name, task, brief: `${name}: look at the disk`, under: `linked:${onA}:${support}` });

test.beforeAll(async () => {
  const port = 8660 + 10 * PROJECTS.indexOf(test.info().project.name);
  const folder = join(tmpdir(), `meatspace-e2e-workers-${port}`);
  rmSync(folder, { recursive: true, force: true });
  a = await started(port);
  b = await started(port + 1);
  support = await space(b, "Support");
  lead = await space(a, "Lead");
  await tell(b, support, "hi");
  await tell(a, lead, "hi");
  mkdirSync(folder, { recursive: true });
  await linkUp(folder, a, b, "server", "laptop");
  onA = (await linkNamed(a, "server")).id;
  onB = (await linkNamed(b, "laptop")).id;
  const gives = { spaces: [support], level: "full", items: [], account: false };
  expect((await b.api.patch(`/api/linked/${onB}`, { data: { gives } })).ok()).toBe(true);
  await expect.poll(async () => (await linkNamed(a, "server")).spaces.length, { timeout: 30_000 }).toBe(1);
});

test.afterAll(async () => {
  await a?.stop();
  await b?.stop();
});

test("agents there can't start agents here until the user turns that on", async ({ page }, info) => {
  await logIn(page, b);
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "laptop" }).click();
  const toggle = page.getByRole("switch", { name: "Let agents on laptop start agents here" });
  await expect(toggle).not.toBeChecked();
  await start("Early", "Check too early");
  await expect.poll(() => heard(a, lead), { timeout: 30_000 }).toContain("take workers from here");
  expect(await spaceOf(b, "Early")).toBeUndefined();

  await toggle.click();
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toContainText("start agents here, which run what they're told");
  await page.screenshot({ path: `test-results/shots/workers-switch-${info.project.name}.png` });
  await page.getByRole("button", { name: "Allow them" }).click();
  await expect.poll(async () => (await linkNamed(b, "laptop")).gives.workers).toBe(true);
  // Heard over there before it's asked for one.
  await expect
    .poll(async () => {
      await call("list_spaces", {});
      return heard(a, lead);
    })
    .toContain("takesWorkers");
});

test("a worker started from there is in the other's tree, reports back, and its task shows on both", async ({
  page,
}, info) => {
  const shot = (name: string) =>
    page.screenshot({ path: `test-results/shots/workers-${name}-${info.project.name}.png` });
  await call("tracker", { action: "add", title: "Look after the server" });
  await start("Disk", "Check the disk");
  await expect.poll(async () => (await spaceOf(b, "Disk"))?.parentId, { timeout: 60_000 }).toBe(support);
  const worker = (await spaceOf(b, "Disk")) as Space;
  await expect.poll(() => heard(b, worker.id), { timeout: 30_000 }).toContain("had you started as its worker");
  expect(await spaceOf(a, "Disk")).toBeUndefined();
  await expect.poll(async () => (await parts()).map((c) => [c.title, c.on])).toEqual([["Check the disk", "server"]]);

  await tell(b, worker.id, `mcp report ${JSON.stringify({ text: "the disk is fine" })}`);
  await expect.poll(() => heard(a, lead), { timeout: 30_000 }).toContain("the disk is fine");

  await logIn(page, a);
  await page.goto(`${a.base}/tracker`);
  await expect(page.getByText("Check the disk").first()).toBeVisible();
  await page.getByText("Check the disk").first().click();
  await expect(page.getByRole("dialog").getByText("server").first()).toBeVisible();
  await shot("tracker");
  // The starter's card names the other Meatspace whole on its handed part, on a phone too.
  await page.keyboard.press("Escape");
  await page.getByText("Look after the server").first().click();
  const named = page.getByRole("dialog").locator(".ms-card-by .ms-machine-name").first();
  await expect(named).toHaveText("server");
  expect(await named.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await shot("part");
  await page.keyboard.press("Escape");

  await logIn(page, b);
  await page.goto(`${b.base}/s/${worker.id}`);
  await expect(
    page.getByRole("heading", { name: "Disk" }).or(page.getByText("look at the disk")).first(),
  ).toBeVisible();
  await shot("worker");

  // Removing the link says what it made and leaves.
  await page.goto(`${b.base}/admin/links`);
  await page.getByRole("button", { name: "laptop" }).click();
  await page.getByRole("button", { name: /^Remove/ }).click();
  await expect(page.getByRole("dialog")).toContainText("Spaces its agents made here stay: Disk.");
  await shot("remove");
});

test("asked while the other side is off, it starts once that's back", async () => {
  await b.stop();
  await expect.poll(async () => (await linkNamed(a, "server")).reachable, { timeout: 60_000 }).toBe(false);
  await start("Later", "Check it later");
  await expect.poll(() => heard(a, lead), { timeout: 30_000 }).toContain("starting");
  await b.start();
  await expect.poll(async () => (await spaceOf(b, "Later"))?.parentId, { timeout: 90_000 }).toBe(support);
  await expect.poll(() => heard(a, lead), { timeout: 60_000 }).toContain('Your worker \\"Later\\" is ready');
});

test("its starter deletes it again", async () => {
  const worker = (await spaceOf(b, "Disk")) as Space;
  await call("delete_space", { spaceId: `linked:${onA}:${worker.id}` });
  await expect.poll(async () => spaceOf(b, "Disk"), { timeout: 30_000 }).toBeUndefined();
});
