// Handing spaces from one throwaway Meatspace to another, on made-up data: both sides' UI (server/src/handover/).
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { hcEnv, projectsFixture, withHc } from "../playwright.config";
import { defaultHcSocket } from "../server/src/terminals/herdr-core/client";
import { json, linkFiles, linkNamed, linkUp, logIn, type Server, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];

test.describe.configure({ mode: "serial" });
test.setTimeout(300_000);

let old: Server;
let box: Server;
let support: string;
let refunds: string;
let schedule: string;
/** When the moved schedule is next due: far enough on to be taken over first. */
const due = () => new Date(Math.ceil((Date.now() + 90_000) / 60_000) * 60_000);
let work: string;
/** What the client on the taking machine keeps for its Sites. */
let siteStorage: string;

test.beforeAll(async ({ browserName: _ }, info) => {
  const port = Number(process.env.MEATSPACE_E2E_PORT ?? 8197) + 700 + PROJECTS.indexOf(info.project.name) * 2;
  const folder = join(tmpdir(), `meatspace-e2e-handover-${port}`);
  mkdirSync(folder, { recursive: true });
  // Where agents on the taking one may work.
  work = join(projectsFixture, `handover-${port}`);
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "code.txt"), "the work");
  mkdirSync(join(work, "site"), { recursive: true });
  writeFileSync(
    join(work, "site", "index.html"),
    `<!doctype html><p id="said"></p><script>said.textContent = localStorage.getItem("greeting") + " / " + localStorage.getItem("mine")</script>`,
  );
  const boxHome = join(tmpdir(), `meatspace-e2e-own-${port + 1}`, "home");
  siteStorage = join(boxHome, ".config", "meatspace-client", "site-storage");
  // The run's own herdr-core, never the machine's.
  const hc = withHc ? defaultHcSocket({ ...process.env, ...hcEnv }, process.getuid?.() ?? 0) : "";
  old = await started(port, { hc });
  box = await started(port + 1);
  await linkUp(folder, old, box, "box", "old");
  expect(linkFiles(folder, "box")).toBeTruthy();
  await expect.poll(async () => (await linkNamed(old, "box")).reachable, { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await linkNamed(box, "old")).reachable, { timeout: 30_000 }).toBe(true);
  const add = async (data: object) => (await json<{ id: string }>(await old.api.post("/api/spaces", { data }))).id;
  const on = { host: "fake", folder: { kind: "existing", path: work } };
  support = await add({ name: "Support", settings: { ...on, preamble: "Answer briefly.", siteFolder: "site" } });
  refunds = await add({ name: "Refunds", parentId: support, settings: on });
  // A workflow of the old one's, run by a schedule, and another of that name on the taking one.
  const flow = await json<{ id: string }>(await old.api.post("/api/flows", { data: { name: "release" } }));
  const theirs = { description: "Ships the week's changes" };
  const etag = (await old.api.get(`/api/flows/${flow.id}`)).headers().etag as string;
  expect((await old.api.patch(`/api/flows/${flow.id}`, { data: theirs, headers: { "if-match": etag } })).ok()).toBe(
    true,
  );
  expect((await box.api.post("/api/flows", { data: { name: "release" } })).ok()).toBe(true);
  mkdirSync(siteStorage, { recursive: true });
  writeFileSync(join(siteStorage, `${support}.json`), '[["greeting","kept hello"],["mine","theirs"]]');
});

test.afterAll(async () => {
  await old?.stop();
  await box?.stop();
});

const shooter = (page: Page, project: string) => (name: string) =>
  page.screenshot({ path: `test-results/shots/handover-${name}-${project}.png`, fullPage: true });

test("offered on one, taken on the other, and the old copy removed", async ({ page, browser }, info) => {
  const shot = shooter(page, info.project.name);
  const at = due();
  const action = { kind: "workflow", workflow: "release" };
  const data = { name: "weekly", spaceId: support, schedule: `${at.getMinutes()} * * * *`, action };
  schedule = (await json<{ id: string }>(await old.api.post("/api/tasks", { data }))).id;
  await logIn(page, old);
  await page.goto(`${old.base}/admin/links/box`);
  const give = page.getByRole("region", { name: "Hand spaces to box" });
  await give.getByRole("combobox", { name: "Space" }).click();
  await page.getByRole("treeitem", { name: "Support" }).click();
  await expect(give.getByText("Support, Refunds")).toBeVisible();
  await give.screenshot({ path: `test-results/shots/handover-pick-${info.project.name}.png` });
  // An open terminal would keep them from being taken, so offering closes it, and one opened later can be closed too.
  const openTerminals = async () => json<unknown[]>(await old.api.get(`/api/terminals?space=${refunds}`));
  const open = async () =>
    expect((await old.api.post("/api/terminals", { data: { spaceId: refunds } })).ok()).toBe(true);
  if (withHc) await open();
  await give.getByRole("button", { name: "Offer" }).click();
  const dialog = page.getByRole("dialog");
  if (withHc) await expect(dialog.getByText("A terminal is open in Refunds. Offering closes it")).toBeVisible();
  await shot("ask");
  await dialog.getByRole("button", { name: withHc ? "Close terminal and offer" : "Offer" }).click();
  await expect(give.getByText("Offered to box")).toBeVisible();
  if (withHc) {
    await expect.poll(openTerminals).toHaveLength(0);
    await open();
    await page.reload();
    await expect(give.getByText("A terminal is open in Refunds, so box can't take the spaces.")).toBeVisible();
    await shot("terminal");
    await give.getByRole("button", { name: "Close terminal" }).click();
    await expect(give.getByText("A terminal is open")).toBeHidden();
    expect(await openTerminals()).toHaveLength(0);
  }
  await shot("offered");

  await logIn(page, box);
  await page.goto(`${box.base}/admin/links/old`);
  const take = page.getByRole("region", { name: "Take spaces from old" });
  await expect(take.getByText("Answer briefly.")).toBeVisible();
  await expect(take.getByText("This link won't show these to old.")).toBeVisible();
  await expect(take.getByText("Support · Workflow release-2")).toBeVisible();
  await expect(take.getByText(/theirs arrives as release-2/)).toBeVisible();
  // One this browser has already isn't overwritten.
  await page.evaluate(() => localStorage.setItem("mine", "own"));
  await take.screenshot({ path: `test-results/shots/handover-offer-${info.project.name}.png` });
  await take.getByRole("button", { name: "Take over" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Take over" }).click();
  await expect(take.getByText("Taken over")).toBeVisible({ timeout: 30_000 });
  await shot("taken");
  type Task = { id: string; enabled: boolean; lastRun?: string; lastOutcome?: string; action: { workflow: string } };
  const moved = async () =>
    (await json<Task[]>(await box.api.get("/api/tasks"))).find((t) => t.id === schedule) as Task;
  expect(await moved()).toMatchObject({ enabled: true, action: { workflow: "release-2" } });
  // Waiting for its time takes minutes, so one size does.
  // It runs at its time, here, and the agent is given the moved workflow. (That agent isn't logged in, so it answers
  // nothing: server/src/handover/over.test.ts has a run through.)
  if (info.project.name === "laptop") {
    await expect.poll(async () => (await moved()).lastRun, { timeout: 200_000, intervals: [5000] }).toBeDefined();
    expect(Date.parse((await moved()).lastRun as string)).toBeGreaterThanOrEqual(at.getTime() - 1000);
    await expect.poll(async () => (await box.api.get("/api/agents/sessions")).text()).toContain("# Workflow: release-");
  }
  const taken = JSON.stringify(await json(await box.api.get("/api/spaces")));
  expect(taken).toContain('"name":"Support"');
  expect(taken).toContain('"name":"Refunds"');
  await take.getByRole("button", { name: "Open Support" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${support}`));
  await page.goto(`${box.base}/site/${support}/`);
  await expect(page.locator("#said")).toHaveText("kept hello / own");
  // Another browser gets what was stored too.
  const other = await (await browser.newContext()).newPage();
  await logIn(other, box);
  await other.goto(`${box.base}/site/${support}/`);
  await expect(other.locator("#said")).toHaveText("kept hello / theirs");
  await other.context().close();

  await logIn(page, old);
  await page.goto(`${old.base}/s/${support}`);
  await expect(page.getByText("Handed to box")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeHidden();
  await shot("old-copy");
  await page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Files" }).click();
  await expect(page.getByText("Files are with box now")).toBeVisible();
  await page.getByRole("button", { name: "Remove 2 old copies" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("Handed to box")).toBeHidden();
  await expect(page).not.toHaveURL(new RegExp(support));
  await expect(page.getByText(/doesn't exist/)).toBeHidden();
  expect(JSON.stringify(await json(await old.api.get("/api/spaces")))).not.toContain('"name":"Support"');
});
