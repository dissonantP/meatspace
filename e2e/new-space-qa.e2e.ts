import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";

// QA flows for the new-space form (task 090). Fixture folders go in the host's first root, read from
// the server, so this also runs against MEATSPACE_E2E_URL on this machine. The other-host flow needs
// a second host in settings.json `hosts`, and skips without one.

type Tree = { id: string; name: string; settings: Record<string, unknown>; children: Tree[] };

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const form = (page: Page) => page.getByRole("dialog", { name: "New space" });
const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });

/** Opens the New space dialog from `name`'s row menu (New subspace), which presets it as the parent. */
async function newSubspaceFromRow(page: Page, name: string) {
  const row = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "New subspace" }).click();
}
const nameBox = (page: Page) => form(page).getByRole("textbox", { name: "Name" });

async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

async function tree(page: Page): Promise<Tree> {
  return (await page.request.get("/api/spaces")).json();
}
const all = (t: Tree): Tree[] => [t, ...t.children.flatMap(all)];
const find = async (page: Page, name: string) => all(await tree(page)).find((s) => s.name === name);
const findWithParent = async (page: Page, name: string) => {
  const parent = all(await tree(page)).find((s) => s.children.some((c) => c.name === name));
  return { parent, space: parent?.children.find((c) => c.name === name) };
};

async function rootOf(page: Page, host = "local"): Promise<string> {
  const res = await page.request.get(`/api/agents/hosts/${host}/folders`);
  return ((await res.json()) as { folders: string[] }).folders[0] as string;
}

async function openFromTopBar(page: Page) {
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
  await expect(form(page)).toBeVisible();
}

async function choose(page: Page, label: "Parent" | "Machine" | "Role", option: RegExp | string) {
  await form(page).getByRole("combobox", { name: label }).click();
  await page.getByRole(label === "Parent" ? "treeitem" : "option", { name: option }).click();
}

/** Picks `root/folder` in the folder browser. */
async function browseTo(page: Page, root: string, folder: string) {
  await form(page).getByRole("button", { name: "Browse…" }).click();
  const browser = page.getByRole("dialog", { name: "Pick a folder" });
  await browser.getByRole("button", { name: `Expand ${basename(root)}` }).click();
  await browser.getByRole("button", { name: folder, exact: true }).click();
  await browser.getByRole("button", { name: `Choose ${folder}` }).click();
  await expect(browser).toBeHidden();
}

test("top bar, only a name: lands under Home, opens, and stays after reload", async ({ page }, info) => {
  await openFromTopBar(page);
  const dialog = form(page);
  await expect(dialog.getByRole("combobox", { name: "Parent" })).toHaveText("local");
  await expect(dialog.getByRole("combobox", { name: "Machine" })).toHaveText("local");
  await expect(dialog.getByRole("radio", { name: "Auto" })).toBeChecked();
  await expect(nameBox(page)).toBeFocused();
  await page.screenshot({ path: info.outputPath("1-form.png") });

  const name = unique("QA top");
  await nameBox(page).fill(name);
  await nameBox(page).press("Enter");
  await expect(dialog).toBeHidden();
  const heading = page.getByRole("region", { name, exact: true }).getByRole("heading", { name });
  await expect(heading).toBeVisible();
  await page.screenshot({ path: info.outputPath("2-created.png") });

  const { parent, space } = await findWithParent(page, name);
  expect(parent?.name).toBe("local");
  expect(space?.settings.host).toBe("local");

  await showNavigator(page);
  await expect(navigator(page).getByRole("button", { name, exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("3-navigator.png") });

  await page.reload();
  await expect(heading).toBeVisible();
});

test("no name, or only spaces: the name is marked and nothing is made", async ({ page }) => {
  await openFromTopBar(page);
  const dialog = form(page);
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(nameBox(page)).toHaveAttribute("aria-invalid", "true");
  await nameBox(page).fill("   ");
  await dialog.getByRole("button", { name: "Create" }).click();
  await expect(nameBox(page)).toHaveAttribute("aria-invalid", "true");
  await expect(dialog).toBeVisible();
  // Nothing nameless was made (other tests make spaces meanwhile, so it's checked by name).
  const nameless = () => tree(page).then((t) => all(t).filter((s) => s.name.trim() === ""));
  expect(await nameless()).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect(await nameless()).toEqual([]);
});

test("navigator row's New subspace: Parent is preset and the child lands there", async ({ page }, info) => {
  const parentName = unique("QA parent");
  const { id } = await (await page.request.post("/api/spaces", { data: { name: parentName } })).json();
  await page.request.post("/api/spaces", { data: { name: unique("QA kid"), parentId: id } });

  await page.goto("/");
  await showNavigator(page);
  await newSubspaceFromRow(page, parentName);
  await expect(form(page).getByRole("combobox", { name: "Parent" })).toHaveText(parentName);
  await page.screenshot({ path: info.outputPath("form.png") });

  const name = unique("QA child");
  await nameBox(page).fill(name);
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(form(page)).toBeHidden();
  await expect(page.getByRole("region", { name, exact: true }).getByRole("heading", { name })).toBeVisible();
  expect((await findWithParent(page, name)).parent?.id).toBe(id);

  // The navigator lists the new child under its parent, which stays collapsed until opened (task 353).
  await showNavigator(page);
  await navigator(page)
    .getByRole("button", { name: `Expand ${parentName}` })
    .click();
  await expect(navigator(page).getByRole("button", { name, exact: true })).toBeVisible();
  await expect(navigator(page).getByRole("button", { name: parentName, exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("created.png") });
});

test("Parent on another host: Host follows it, and back", async ({ page }, info) => {
  const hosts: string[] = await (await page.request.get("/api/agents/hosts")).json();
  const far = hosts.find((h) => h !== "local");
  test.skip(!far, "needs a second host in settings.json");
  const parentName = unique("QA far");
  const made = await page.request.post("/api/spaces", { data: { name: parentName, settings: { host: far } } });
  expect(made.ok()).toBe(true);

  await openFromTopBar(page);
  const host = form(page).getByRole("combobox", { name: "Machine" });
  await expect(host).toHaveText("local");
  await choose(page, "Parent", new RegExp(parentName));
  await expect(host).toHaveText(far as string);
  await page.screenshot({ path: info.outputPath("host-follows.png") });
  await choose(page, "Parent", /^local$/);
  await expect(host).toHaveText("local");
  await choose(page, "Parent", new RegExp(parentName));
  await expect(host).toHaveText(far as string);

  // Auto there is made on the parent's host.
  const name = unique("QA far child");
  await nameBox(page).fill(name);
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(form(page)).toBeHidden();
  const { parent, space } = await findWithParent(page, name);
  expect(parent?.name).toBe(parentName);
  expect(space?.settings.host).toBe(far);

  // A grandchild from the navigator row's menu starts on that host too.
  await page.goto("/");
  await showNavigator(page);
  await newSubspaceFromRow(page, parentName);
  await expect(form(page).getByRole("combobox", { name: "Machine" })).toHaveText(far as string);
});

test("Existing folder picked in the folder browser", async ({ page }, info) => {
  const root = await rootOf(page);
  const folder = `qa-existing-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  mkdirSync(join(root, folder), { recursive: true });

  await openFromTopBar(page);
  const name = unique("QA existing");
  await nameBox(page).fill(name);
  await form(page).getByText("Existing folder").click();
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(form(page).getByRole("textbox", { name: "Folder" })).toHaveAttribute("aria-invalid", "true");
  expect(await find(page, name)).toBeUndefined();

  await browseTo(page, root, folder);
  await expect(form(page).getByRole("textbox", { name: "Folder" })).toHaveValue(join(root, folder));
  await page.screenshot({ path: info.outputPath("picked.png") });
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(form(page)).toBeHidden();
  await expect(page.getByRole("region", { name, exact: true }).getByRole("heading", { name })).toBeVisible();
  expect((await find(page, name))?.settings.folder).toEqual({ kind: "existing", path: join(root, folder) });
});

test("New worktree of a real git repo", async ({ page }, info) => {
  const root = await rootOf(page);
  const repoName = `qa-repo-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const repo = join(root, repoName);
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "user.email=qa@example.com", "-c", "user.name=qa", ...args], { cwd: repo }).toString();
  git("init", "-q", "-b", "main");
  writeFileSync(join(repo, "README.md"), "hi\n");
  git("add", ".");
  git("commit", "-qm", "first");

  await openFromTopBar(page);
  const name = unique("QA worktree");
  await nameBox(page).fill(name);
  await form(page).getByText("New worktree").click();
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(form(page).getByRole("textbox", { name: "Repo" })).toHaveAttribute("aria-invalid", "true");
  expect(await find(page, name)).toBeUndefined();

  await browseTo(page, root, repoName);
  await expect(form(page).getByRole("textbox", { name: "Repo" })).toHaveValue(repo);
  await page.screenshot({ path: info.outputPath("picked.png") });
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(form(page)).toBeHidden();
  await expect(page.getByRole("region", { name, exact: true }).getByRole("heading", { name })).toBeVisible();

  const made = (await find(page, name))?.settings.folder as {
    kind: string;
    path: string;
    repo: string;
    branch: string;
  };
  expect(made).toMatchObject({ kind: "new-worktree", repo });
  expect(existsSync(join(made.path, "README.md"))).toBe(true);
  expect(git("worktree", "list")).toContain(made.path);
  expect(git("branch", "--list", made.branch).trim()).not.toBe("");
});

test("a plain folder as New worktree's repo: the error shows and nothing is made", async ({ page }) => {
  const root = await rootOf(page);
  const folder = `qa-plain-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  mkdirSync(join(root, folder), { recursive: true });
  await openFromTopBar(page);
  const name = unique("QA plain");
  await nameBox(page).fill(name);
  await form(page).getByText("New worktree").click();
  await browseTo(page, root, folder);
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(form(page).locator(".ms-state, [role=alert]").first()).toBeVisible();
  await expect(form(page)).toBeVisible();
  expect(await find(page, name)).toBeUndefined();
});

test("Role: the default role is preselected and None isn't offered, so the space gets a role", async ({
  page,
}, info) => {
  // It sets the app's default role for a moment, so it runs in one project only.
  test.skip(info.project.name !== "laptop", "sets the default role; once is enough");
  const id = `qa-role-${Date.now().toString(36)}`;
  const made = await page.request.post("/api/roles", { data: { id, name: `QA ${id}`, prompt: "QA" } });
  expect(made.ok()).toBe(true);
  const { version } = await made.json();
  // PUT and DELETE are checked against the page's origin.
  const origin = new URL(info.project.use.baseURL as string).origin;
  try {
    expect((await page.request.put(`/api/roles/${id}/default`, { headers: { origin } })).ok()).toBe(true);
    await openFromTopBar(page);
    await expect(form(page).getByRole("combobox", { name: "Role" })).toHaveText(`QA ${id}`);
    await form(page).getByRole("combobox", { name: "Role" }).click();
    await expect(page.getByRole("option", { name: /^None$/ })).toHaveCount(0);
    await page.keyboard.press("Escape");
    const name = unique("QA default role");
    await nameBox(page).fill(name);
    await form(page).getByRole("button", { name: "Create" }).click();
    await expect(form(page)).toBeHidden();
    expect((await find(page, name))?.settings.role).toBe(id);
  } finally {
    await page.request.delete(`/api/roles/${id}`, { headers: { origin, "If-Match": version } });
  }
});
