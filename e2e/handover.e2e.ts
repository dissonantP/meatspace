// Handing spaces from one throwaway Meatspace to another, on made-up data: both sides' UI (server/src/handover/).
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";
import { json, linkFiles, linkNamed, linkUp, logIn, type Server, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];

test.describe.configure({ mode: "serial" });
test.setTimeout(120_000);

let old: Server;
let box: Server;
let support: string;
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
  old = await started(port);
  box = await started(port + 1);
  await linkUp(folder, old, box, "box", "old");
  expect(linkFiles(folder, "box")).toBeTruthy();
  await expect.poll(async () => (await linkNamed(old, "box")).reachable, { timeout: 30_000 }).toBe(true);
  await expect.poll(async () => (await linkNamed(box, "old")).reachable, { timeout: 30_000 }).toBe(true);
  const add = async (data: object) => (await json<{ id: string }>(await old.api.post("/api/spaces", { data }))).id;
  const on = { host: "fake", folder: { kind: "existing", path: work } };
  support = await add({ name: "Support", settings: { ...on, preamble: "Answer briefly.", siteFolder: "site" } });
  await add({ name: "Refunds", parentId: support, settings: on });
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
  await logIn(page, old);
  await page.goto(`${old.base}/admin/links/box`);
  const give = page.getByRole("region", { name: "Hand spaces to box" });
  await give.getByRole("combobox", { name: "Space" }).click();
  await page.getByRole("treeitem", { name: "Support" }).click();
  await expect(give.getByText("Support, Refunds")).toBeVisible();
  await give.screenshot({ path: `test-results/shots/handover-pick-${info.project.name}.png` });
  await give.getByRole("button", { name: "Offer" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Offer" }).click();
  await expect(give.getByText("Offered to box")).toBeVisible();
  await shot("offered");

  await logIn(page, box);
  await page.goto(`${box.base}/admin/links/old`);
  const take = page.getByRole("region", { name: "Take spaces from old" });
  await expect(take.getByText("Answer briefly.")).toBeVisible();
  // One this browser has already isn't overwritten.
  await page.evaluate(() => localStorage.setItem("mine", "own"));
  await take.screenshot({ path: `test-results/shots/handover-offer-${info.project.name}.png` });
  await take.getByRole("button", { name: "Take over" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Take over" }).click();
  await expect(take.getByText("Taken over")).toBeVisible({ timeout: 30_000 });
  await shot("taken");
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
