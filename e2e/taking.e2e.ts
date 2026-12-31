// Two throwaway Meatspaces (see linked-servers.ts): "laptop" offers items of its own and its Claude login, "server"
// takes what it picks, in Admin.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { linkNamed, linkUp, logIn, password, type Server, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];

test.describe.configure({ mode: "serial" });
test.setTimeout(150_000);

let laptop: Server;
let server: Server;

const at = (of: Server, path: string) => join(of.dir, "claude", path);
const write = (of: Server, path: string, text: string) => {
  mkdirSync(dirname(at(of, path)), { recursive: true });
  writeFileSync(at(of, path), text);
};
const read = (of: Server, path: string) => (existsSync(at(of, path)) ? readFileSync(at(of, path), "utf8") : "");
const skill = (body: string) => `---\nname: notes\ndescription: How to take notes\n---\n${body}\n`;

test.beforeAll(async () => {
  const port = 8760 + 10 * PROJECTS.indexOf(test.info().project.name);
  const folder = join(tmpdir(), `meatspace-e2e-taking-${port}`);
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  laptop = await started(port);
  server = await started(port + 1);
  write(laptop, "skills/notes/SKILL.md", skill("Write it down."));
  write(laptop, "skills/tidy/SKILL.md", "---\nname: tidy\ndescription: How to tidy\n---\nPut it back.\n");
  write(laptop, "CLAUDE.md", "Be brief.\n");
  write(laptop, "workflows/ship.js", "export default 'ship';\n");
  write(
    laptop,
    ".credentials.json",
    JSON.stringify({
      claudeAiOauth: {
        accessToken: "made-up-access",
        refreshToken: "made-up-refresh",
        subscriptionType: "max",
        expiresAt: Date.now() + 3600_000,
        scopes: ["user:inference"],
      },
    }),
  );
  chmodSync(at(laptop, ".credentials.json"), 0o600);
  write(
    laptop,
    ".claude.json",
    JSON.stringify({ oauthAccount: { accountUuid: "a", organizationUuid: "o", emailAddress: "a@example.com" } }),
  );
  write(server, "CLAUDE.md", "The server's own.\n");
  await linkUp(folder, server, laptop, "laptop", "server");
  await expect.poll(async () => (await linkNamed(server, "laptop")).reachable, { timeout: 30_000 }).toBe(true);
});

test.afterAll(async () => {
  await laptop?.stop();
  await server?.stop();
});

const shot = (page: Page, name: string) =>
  page.screenshot({ path: `test-results/shots/taking-${name}-${test.info().project.name}.png`, fullPage: true });
const takeFrom = (page: Page) => page.getByRole("region", { name: "Copied from laptop" });
/** A type's row is closed to begin with. */
const open = async (page: Page, ...types: string[]) => {
  for (const type of types) await takeFrom(page).locator("summary", { hasText: type }).click();
};
const item = (page: Page, name: string) => page.getByRole("checkbox", { name: new RegExp(`^${name}`) });

test("what may be taken is picked in the link's settings, one by one", async ({ page }) => {
  await logIn(page, laptop);
  await page.goto(`${laptop.base}/admin/links`);
  await page.getByRole("button", { name: "server" }).click();
  await expect(page).toHaveURL(/\/admin\/links\/server$/);
  const dialog = page.getByRole("region", { name: "server may copy" });
  await dialog.getByRole("checkbox", { name: "All skills" }).check();
  // Ticking a whole type opens it, so what it took is seen.
  await expect(dialog.getByRole("checkbox", { name: "tidy", exact: true })).toBeVisible();
  await shot(page, "opened");
  await dialog.getByRole("checkbox", { name: "All skills" }).uncheck();
  for (const [group, name] of [
    ["Instructions", "CLAUDE.md"],
    ["Skills", "notes"],
    ["Workflows", "ship"],
  ]) {
    if (group !== "Skills") await dialog.locator("summary", { hasText: group }).click();
    await dialog.getByRole("checkbox", { name, exact: true }).check();
  }
  const all = dialog.getByRole("checkbox", { name: "All skills" });
  await expect(all).toBeChecked({ indeterminate: true });
  await all.check();
  await expect(dialog.getByRole("checkbox", { name: "tidy", exact: true })).toBeChecked();
  await all.uncheck();
  await expect(dialog.getByRole("checkbox", { name: "notes", exact: true })).not.toBeChecked();
  // Round to the part that was picked, then to all.
  await all.click();
  await expect(all).toBeChecked({ indeterminate: true });
  await expect(dialog.getByRole("checkbox", { name: "tidy", exact: true })).not.toBeChecked();
  await all.check();
  await dialog.getByRole("switch", { name: "Can use this machine's Claude login" }).check();
  await shot(page, "offer");
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await page.getByRole("button", { name: "Lend it" }).click();
  await expect(save).toBeDisabled();
});

test("the other takes what it picks, reviews code and what would replace its own", async ({ page }) => {
  await logIn(page, server);
  await page.goto(`${server.base}/admin/links/laptop`);
  await expect(takeFrom(page).locator("summary", { hasText: "Skills" })).toBeVisible({ timeout: 45_000 });
  await open(page, "Skills");
  await shot(page, "offered");
  const skills = page.getByRole("checkbox", { name: "All skills" });
  await skills.click();
  await expect.poll(() => read(server, "skills/notes/SKILL.md")).toContain("Write it down.");
  await expect(item(page, "notes")).toBeChecked();
  await skills.click();
  await expect(item(page, "notes")).not.toBeChecked();
  await skills.click();
  await expect(skills).toBeChecked();
  await item(page, "tidy").click();
  await expect(skills).toBeChecked({ indeterminate: true });
  await shot(page, "partial");

  await open(page, "Instructions", "Workflows");
  await item(page, "CLAUDE.md").click();
  await item(page, "ship").click();
  const review = () => page.getByRole("button", { name: "Review", exact: true });
  await expect(review()).toHaveCount(2);
  await shot(page, "waiting");
  expect(read(server, "CLAUDE.md")).toBe("The server's own.\n");
  expect(read(server, "workflows/ship.js")).toBe("");

  // Also from the Overview, which says where approving replaces the user's own.
  await page.goto(`${server.base}/admin/overview`);
  const own = page.getByRole("listitem").filter({ hasText: "New instructions file to review: CLAUDE.md" });
  await expect(own).toContainText("Approving replaces your own one here.");
  await shot(page, "overview");
  await own.getByRole("button", { name: "Review" }).click();
  await expect(page.getByRole("dialog").getByRole("button", { name: "Replace" })).toBeEnabled();
  await expect(page.getByRole("dialog")).toContainText("- The server's own.");
  await shot(page, "overview-review");
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await page.goto(`${server.base}/admin/links/laptop`);
  await open(page, "Instructions", "Workflows");
  for (let left = 2; left; left--) {
    await review().first().click();
    const dialog = page.getByRole("dialog");
    const approve = dialog.getByRole("button", { name: /^(Approve|Replace)$/ });
    await expect(approve).toBeEnabled();
    await shot(page, `review-${left}`);
    await approve.click();
    await expect(review()).toHaveCount(left - 1);
  }
  expect(read(server, "CLAUDE.md")).toBe("Be brief.\n");
  expect(read(server, "workflows/ship.js")).toContain("ship");

  await page.getByRole("switch", { name: "Use its Claude login on this machine" }).click();
  await expect.poll(() => read(server, ".credentials.json")).toContain("made-up-access");
  expect(read(server, ".credentials.json")).not.toContain("made-up-refresh");
  await shot(page, "taken");
});

test("with the source off nothing changes, and after restarts it follows again", async ({ page }) => {
  await laptop.stop();
  write(laptop, "skills/notes/SKILL.md", skill("Changed while off."));
  await logIn(page, server);
  await page.goto(`${server.base}/admin/links/laptop`);
  await expect(takeFrom(page).getByText("Not connected")).toBeVisible({ timeout: 45_000 });
  await shot(page, "off");
  expect(read(server, "skills/notes/SKILL.md")).toContain("Write it down.");

  await server.restart();
  await server.api.post("/api/login", { data: { password } });
  await laptop.start();
  await expect.poll(() => read(server, "skills/notes/SKILL.md"), { timeout: 90_000 }).toContain("Changed while off.");
});

test("changing one here makes it this one's own", async ({ page }) => {
  write(server, "skills/notes/SKILL.md", skill("The server's way."));
  await logIn(page, server);
  await page.goto(`${server.base}/admin/links/laptop`);
  await open(page, "Skills");
  await expect(page.getByText("changed here", { exact: true })).toBeVisible({ timeout: 45_000 });
  await shot(page, "yours");
  await page.getByRole("switch", { name: "Use its Claude login on this machine" }).click();
  await expect.poll(() => read(server, ".credentials.json")).not.toContain("made-up-access");
});
