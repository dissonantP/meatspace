import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_HOST } from "../playwright.config";

// QA's flows for the Navigator leftovers bundle: Columns mode (088), the host dialog's Command following
// the prefix (164) and New git repo / New worktree on another host (158). Task 148 is covered by
// `npm run check` and the e2e files it touched.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the hosts of the server playwright.config.ts starts");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const isPhone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 700;

async function newSpace(page: Page, name: string, parentId?: string, settings?: Record<string, unknown>) {
  const res = await page.request.post("/api/spaces", {
    data: { name, ...(parentId && { parentId }), ...(settings && { settings }) },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { id: string; settings: { folder?: Record<string, string> } };
}

// ---------------------------------------------------------------- 088 Columns mode

const nav = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const row = (page: Page, name: string) => nav(page).locator(".ms-row", { hasText: name });
const crumbs = (page: Page) => nav(page).getByRole("navigation", { name: "Root's parent spaces" });
const up = (page: Page) => nav(page).getByRole("button", { name: "Up", exact: true });
const toggle = (page: Page) => page.getByRole("button", { name: "Toggle spaces sidebar" });

/** A > B > C > D, each level with a leaf sibling too: three levels to drill with chevrons. */
async function deepTree(page: Page) {
  const s = unique("t");
  const n = {
    a: `Alpha ${s}`,
    b: `Bravo ${s}`,
    c: `Charlie ${s}`,
    d: `Delta ${s}`,
    leafA: `LeafA ${s}`,
    leafB: `LeafB ${s}`,
  };
  const a = await newSpace(page, n.a);
  const b = await newSpace(page, n.b, a.id);
  await newSpace(page, n.leafA, a.id);
  const c = await newSpace(page, n.c, b.id);
  await newSpace(page, n.leafB, b.id);
  await newSpace(page, n.d, c.id);
  return n;
}

async function showNavigator(page: Page) {
  if (isPhone(page) && !(await nav(page).isVisible())) await toggle(page).click();
  await expect(nav(page)).toBeVisible();
}

/** The navigator's list has no horizontal overflow and stays inside the viewport. */
async function expectNoClipping(page: Page) {
  const vw = page.viewportSize()?.width ?? 0;
  const box = await nav(page).boundingBox();
  expect(box && box.x + box.width).toBeLessThanOrEqual(vw + 0.5);
  const overflow = await nav(page).evaluate((el) =>
    [...el.querySelectorAll<HTMLElement>(".ms-nav-list, .ms-nav-crumbs, .ms-nav-bar")]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => `${e.className}: ${e.scrollWidth} > ${e.clientWidth}`),
  );
  expect(overflow).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(vw);
}

test.describe("088 Columns mode", () => {
  test.beforeEach(async ({ page }) => {
    await page.goto("/");
    await page.evaluate(() => {
      localStorage.removeItem("meatspace.navigatorWidth");
      localStorage.removeItem("meatspace.dock");
    });
  });

  test("drill three levels with chevrons, back with the breadcrumb and Up; rows, root and crumbs as decided", async ({
    page,
  }, info) => {
    const n = await deepTree(page);
    await page.reload();
    await showNavigator(page);
    const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });

    // Up shares the search bar's row (only once there's a parent to go up to).
    await expect(up(page)).toHaveCount(0);
    await expect(crumbs(page)).toHaveCount(0);

    await row(page, n.a).getByRole("button", { name: "Show subspaces" }).click();
    await row(page, n.b).getByRole("button", { name: "Show subspaces" }).click();
    await row(page, n.c).getByRole("button", { name: "Show subspaces" }).click();
    await expect(row(page, n.c)).toHaveClass(/raised/);
    await expect(row(page, n.d)).toBeVisible();
    await expect(row(page, n.b)).toHaveCount(0);
    await shot("088-drilled");

    // The root: first row, raised, no chevron; its dot and name line up with its child's.
    const list = nav(page).locator(".ms-nav-list");
    await expect(list.locator(".ms-row").first()).toHaveText(new RegExp(n.c));
    await expect(row(page, n.c).getByRole("button", { name: "Show subspaces" })).toHaveCount(0);
    const dotX = async (name: string) =>
      (await row(page, name).locator(".ms-state, [role=img]").first().boundingBox())?.x;
    const nameX = async (name: string) => (await row(page, name).getByRole("button", { name }).boundingBox())?.x;
    expect(await dotX(n.c)).toBe(await dotX(n.d));
    expect(await nameX(n.c)).toBe(await nameX(n.d));
    // Each row has the ⋯ menu.
    await expect(row(page, n.c).getByRole("button", { name: "More" })).toHaveCount(1);
    await expect(row(page, n.d).getByRole("button", { name: "More" })).toHaveCount(1);
    // The last row is New space.
    await expect(list.locator(".ms-row").last()).toHaveText(/New space/);

    // Ancestors as a muted, one-row breadcrumb above the root.
    await expect(crumbs(page).getByRole("button")).toHaveText(["Home", n.a, n.b]);
    const crumbBox = await crumbs(page).boundingBox();
    const rootBox = await row(page, n.c).boundingBox();
    expect(crumbBox && rootBox && crumbBox.y + crumbBox.height).toBeLessThanOrEqual((rootBox?.y ?? 0) + 0.5);
    expect(Math.round(crumbBox?.height ?? 0)).toBe(Math.round(rootBox?.height ?? -1));

    // Up shares the search bar's row.
    const upBox = await up(page).boundingBox();
    const searchBox = await nav(page).getByRole("searchbox").or(nav(page).getByRole("combobox")).first().boundingBox();
    expect(
      upBox && searchBox && Math.abs(upBox.y + upBox.height / 2 - (searchBox.y + searchBox.height / 2)),
    ).toBeLessThan(4);

    // Rows fill the navigator's width and nothing clips.
    const navBox = await nav(page).boundingBox();
    const dBox = await row(page, n.d).boundingBox();
    expect(Math.abs((dBox?.width ?? 0) - (navBox?.width ?? 0))).toBeLessThanOrEqual(2);
    await expectNoClipping(page);

    // The breadcrumb drills to an ancestor; Up goes to the root's parent, then to the top.
    await crumbs(page).getByRole("button", { name: n.b }).click();
    await expect(row(page, n.b)).toHaveClass(/raised/);
    await expect(crumbs(page).getByRole("button")).toHaveText(["Home", n.a]);
    await up(page).click();
    await expect(row(page, n.a)).toHaveClass(/raised/);
    await expect(crumbs(page).getByRole("button")).toHaveText(["Home"]);
    await up(page).click();
    await expect(up(page)).toHaveCount(0);
    await expect(crumbs(page)).toHaveCount(0);
    await expect(row(page, n.a)).not.toHaveClass(/raised/);
  });

  test("a leaf opens and the navigator stays; a space with children opens and becomes the root; the open one is marked", async ({
    page,
  }, info) => {
    const n = await deepTree(page);
    await page.reload();
    await showNavigator(page);
    await row(page, n.a).getByRole("button", { name: "Show subspaces" }).click();

    // A leaf: opens, the root stays Alpha.
    await row(page, n.leafA).getByRole("button", { name: n.leafA }).click();
    await expect(page.getByRole("heading", { name: n.leafA })).toBeVisible();
    await showNavigator(page);
    await expect(row(page, n.a)).toHaveClass(/raised/);
    await expect(row(page, n.leafA)).toHaveClass(/selected/);
    // The accent wash and the left bar.
    const look = (name: string) =>
      row(page, name).evaluate((e) => {
        const s = getComputedStyle(e);
        return { bg: s.backgroundColor, bar: s.boxShadow };
      });
    const wash = await nav(page).evaluate((el) => {
      const probe = document.createElement("div");
      probe.style.background = "var(--accent-wash)";
      el.append(probe);
      const c = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return c;
    });
    expect(wash).not.toBe("rgba(0, 0, 0, 0)");
    expect((await look(n.leafA)).bg).toBe(wash);
    expect((await look(n.leafA)).bar).toMatch(/inset/);
    await page.screenshot({ path: info.outputPath("088-leaf-open.png") });

    // Survives a reload.
    await page.reload();
    await showNavigator(page);
    await expect(row(page, n.a)).toHaveClass(/raised/);
    await expect(row(page, n.leafA)).toHaveClass(/selected/);

    // A space with children: opens and becomes the root, and is the one marked open.
    await row(page, n.b).getByRole("button", { name: n.b }).click();
    await expect(page.getByRole("heading", { name: n.b })).toBeVisible();
    await showNavigator(page);
    await expect(row(page, n.b)).toHaveClass(/raised/);
    await expect(row(page, n.b)).toHaveClass(/selected/);
    await expect(row(page, n.leafB)).toBeVisible();
    await expect(row(page, n.leafA)).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("088-parent-open.png") });
    // The open space has the accent wash and left bar, also when it's the root (06).
    expect((await look(n.b)).bar).toMatch(/inset/);
    expect((await look(n.b)).bg).toBe(wash);
  });

  test("long names and a deep path: the crumbs stay one row and nothing clips", async ({ page }, info) => {
    const s = unique("deep");
    let parent: string | undefined;
    const names: string[] = [];
    for (let i = 0; i < 7; i++) {
      const name = `A rather long space name number ${i} ${s}`;
      names.push(name);
      parent = (await newSpace(page, name, parent)).id;
    }
    await newSpace(page, `Leaf ${s}`, parent);
    await page.reload();
    await showNavigator(page);
    for (const name of names) await row(page, name).getByRole("button", { name: "Show subspaces" }).click();
    const last = names.at(-1) as string;
    await expect(row(page, last)).toHaveClass(/raised/);
    // Far ancestors that don't fit give way to a leading "…"; the root's parent is the last crumb.
    await expect(crumbs(page).getByRole("button").first()).toHaveText("…");
    await expect(crumbs(page).getByRole("button").last()).toHaveText(names.at(-2) as string);
    const crumbBox = await crumbs(page).boundingBox();
    const rootBox = await row(page, last).boundingBox();
    expect(Math.round(crumbBox?.height ?? 0)).toBe(Math.round(rootBox?.height ?? -1));
    // The last crumb (the root's parent) stays readable.
    const parentCrumb = crumbs(page).getByRole("button", { name: names.at(-2) as string });
    expect(await parentCrumb.evaluate((e) => e.getBoundingClientRect().width)).toBeGreaterThan(40);
    // No crumb is cut in two by the line's edge: each is wholly shown or wholly hidden.
    const cut = await crumbs(page).evaluate((line) => {
      const box = line.getBoundingClientRect();
      return [...line.querySelectorAll("button")]
        .filter((b) => {
          const r = b.getBoundingClientRect();
          return r.left < box.left - 0.5 && r.right > box.left + 0.5;
        })
        .map((b) => b.textContent);
    });
    expect(cut).toEqual([]);
    await page.screenshot({ path: info.outputPath("088-deep.png") });
    await expectNoClipping(page);

    // "…" drills to the nearest ancestor it stands for.
    const hidden = (await crumbs(page).getByRole("button").first().getAttribute("title")) as string;
    await crumbs(page).getByRole("button").first().click();
    await expect(row(page, hidden)).toHaveClass(/raised/);
  });

  test("a deep path's crumbs refit when the navigator is dragged wider or narrower", async ({ page }) => {
    test.skip(isPhone(page), "the navigator takes the whole phone screen");
    const s = unique("refit");
    let parent: string | undefined;
    const names: string[] = [];
    for (let i = 0; i < 5; i++) {
      const name = `Middling name ${i} ${s}`;
      names.push(name);
      parent = (await newSpace(page, name, parent)).id;
    }
    await page.reload();
    for (const name of names.slice(0, -1))
      await row(page, name).getByRole("button", { name: "Show subspaces" }).click();
    const buttons = crumbs(page).getByRole("button");
    const dragTo = async (x: number) => {
      const box = await nav(page).locator(".ms-nav-grab").boundingBox();
      if (!box) throw new Error("no edge");
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await page.mouse.down();
      await page.mouse.move(x, box.y + box.height / 2, { steps: 5 });
      await page.mouse.up();
    };
    // Narrow (the default fits more on a wide screen, since 180), the path is too long for its line.
    await dragTo(280);
    await expect(buttons.first()).toHaveText("…");
    const narrowCount = await buttons.count();

    const vw = page.viewportSize()?.width ?? 0;
    await dragTo(Math.min(vw - 300, 1100));
    // Wider: the whole path (Home plus the root's 3 other ancestors) shows, without "…".
    await expect(buttons).toHaveText(["Home", ...names.slice(0, -2)]);
    await dragTo(280);
    await expect(buttons.first()).toHaveText("…");
    expect(await buttons.count()).toBe(narrowCount);
    await expectNoClipping(page);
  });
});

// ---------------------------------------------------------------- 164 host Command from the prefix

const section = (page: Page) => page.locator(".ms-admin-section");
async function openHosts(page: Page) {
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "Admin" }).click();
  await page.getByRole("navigation", { name: "Admin sections" }).getByRole("button", { name: "Hosts" }).click();
}

test.describe("164 host Command follows the prefix", () => {
  test("Add host: Command fills in from the prefix and follows it; an override is kept after saving and reopening", async ({
    page,
  }, info) => {
    const name = unique("qa");
    await openHosts(page);
    await section(page).getByRole("button", { name: "Add host" }).click();
    const add = page.getByRole("dialog", { name: "Add host" });
    const prefix = add.getByRole("textbox", { name: "Command prefix" });
    const command = add.getByRole("textbox", { name: "Command", exact: true });
    // Prefix comes before Command.
    expect((await prefix.boundingBox())?.y ?? 0).toBeLessThan((await command.boundingBox())?.y ?? 0);
    await expect(command).toHaveValue("claude-agent-acp");

    await add.getByRole("textbox", { name: "Name" }).fill(name);
    await prefix.pressSequentially("sh -c");
    await expect(command).toHaveValue("sh -c claude-agent-acp");
    await prefix.fill("ssh -T 'my box'");
    await expect(command).toHaveValue("ssh -T 'my box' claude-agent-acp");
    await prefix.fill("");
    await expect(command).toHaveValue("claude-agent-acp");
    await prefix.fill("sh -c");
    await expect(command).toHaveValue("sh -c claude-agent-acp");
    await page.screenshot({ path: info.outputPath("164-follow.png") });

    // An edited Command no longer follows.
    await command.fill("sprite exec -s box /opt/acp");
    await prefix.fill("env");
    await expect(command).toHaveValue("sprite exec -s box /opt/acp");
    await add.getByRole("textbox", { name: "Roots" }).fill("/srv/work");
    await add.getByRole("button", { name: "Add" }).click();
    await expect(add).toBeHidden();
    try {
      const saved = (await (await page.request.get("/api/hosts")).json()).find(
        (h: { name: string }) => h.name === name,
      );
      expect(saved).toMatchObject({ command: ["sprite", "exec", "-s", "box", "/opt/acp"], prefix: ["env"] });
      await page.reload();
      await section(page)
        .getByRole("button", { name: new RegExp(`^${name}( |$)`) })
        .click();
      const dialog = page.getByRole("dialog", { name });
      await expect(dialog.getByRole("textbox", { name: "Command", exact: true })).toHaveValue(
        "sprite exec -s box /opt/acp",
      );
      // Still an override: changing the prefix in the edit dialog leaves it.
      await dialog.getByRole("textbox", { name: "Command prefix" }).fill("sh -c");
      await expect(dialog.getByRole("textbox", { name: "Command", exact: true })).toHaveValue(
        "sprite exec -s box /opt/acp",
      );
      await expect(dialog.getByRole("status")).toHaveText("Saved");
      await page.screenshot({ path: info.outputPath("164-kept.png") });
    } finally {
      await page.request.delete(`/api/hosts/${name}`);
    }
  });

  test("a saved host whose Command is still the default keeps following its prefix in the edit dialog", async ({
    page,
  }) => {
    const name = unique("qd");
    await openHosts(page);
    await section(page).getByRole("button", { name: "Add host" }).click();
    const add = page.getByRole("dialog", { name: "Add host" });
    await add.getByRole("textbox", { name: "Name" }).fill(name);
    await add.getByRole("textbox", { name: "Command prefix" }).fill("sh -c");
    await add.getByRole("textbox", { name: "Roots" }).fill("/srv/work");
    await add.getByRole("button", { name: "Add" }).click();
    await expect(add).toBeHidden();
    try {
      await section(page)
        .getByRole("button", { name: new RegExp(`^${name}( |$)`) })
        .click();
      const dialog = page.getByRole("dialog", { name });
      const command = dialog.getByRole("textbox", { name: "Command", exact: true });
      await expect(command).toHaveValue("sh -c claude-agent-acp");
      await dialog.getByRole("textbox", { name: "Command prefix" }).fill("env");
      await expect(command).toHaveValue("env claude-agent-acp");
      await expect(dialog.getByRole("status")).toHaveText("Saved");
      const saved = (await (await page.request.get("/api/hosts")).json()).find(
        (h: { name: string }) => h.name === name,
      );
      expect(saved).toMatchObject({ command: ["env", "claude-agent-acp"], prefix: ["env"] });
    } finally {
      await page.request.delete(`/api/hosts/${name}`);
    }
  });
});

// ---------------------------------------------------------------- 158 New git repo / New worktree on another host

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();

test.describe("158 New git repo and New worktree on another host", () => {
  // Server state only; one project is enough.
  test.skip(({ viewport }) => viewport?.width !== 1440, "API-level");

  /** A host of the test's own whose prefix is `sh -c`, with its root in a fresh folder. */
  async function shHost(page: Page) {
    const name = unique("shc");
    const root = realpathSync(mkdtempSync(join(tmpdir(), "qa158-")));
    const res = await page.request.put(`/api/hosts/${name}`, {
      data: { command: ["sh", "-c", "exit 1"], prefix: ["sh", "-c"], roots: [root] },
      headers: { "if-none-match": "*" },
    });
    expect(res.ok(), await res.text()).toBe(true);
    return { name, root };
  }

  for (const kind of ["env", "sh -c"] as const) {
    test(`prefix ${kind}: New git repo, then New worktree of a repo there; both folders with the right git state`, async ({
      page,
    }) => {
      const host = kind === "env" ? { name: FAKE_HOST, root: tmpdir() } : await shHost(page);
      const made: string[] = [];
      try {
        const repoSpace = await newSpace(page, unique("Repo QA"), undefined, {
          host: host.name,
          folder: { kind: "new-repo" },
        });
        const repo = repoSpace.settings.folder?.path as string;
        made.push(repo);
        expect(repoSpace.settings.folder).toMatchObject({ kind: "new-repo" });
        expect(dirname(repo)).toBe(host.root);
        expect(statSync(repo).isDirectory()).toBe(true);
        expect(git(repo, "rev-parse", "--show-toplevel")).toBe(realpathSync(repo));
        expect(git(repo, "rev-parse", "--is-bare-repository")).toBe("false");
        // Stored on the space after a fetch too.
        const fetched = await (await page.request.get(`/api/spaces/${(repoSpace as { id: string }).id}`)).json();
        expect(fetched.settings).toMatchObject({ host: host.name, folder: { kind: "new-repo", path: repo } });

        // A worktree needs a main branch: commit in the new repo.
        writeFileSync(join(repo, "README.md"), "hi\n");
        git(repo, "add", ".");
        git(repo, "-c", "user.name=qa", "-c", "user.email=qa@x", "commit", "-qm", "first");
        git(repo, "branch", "-M", "main");

        const wtName = unique("Feature Wt");
        const wtSpace = await newSpace(page, wtName, undefined, {
          host: host.name,
          folder: { kind: "new-worktree", repo },
        });
        const wt = wtSpace.settings.folder as { kind: string; path: string; repo: string; branch: string };
        made.push(wt.path);
        expect(wt).toMatchObject({ kind: "new-worktree", repo });
        expect(dirname(wt.path)).toBe(host.root);
        expect(existsSync(join(wt.path, "README.md"))).toBe(true);
        expect(git(wt.path, "rev-parse", "--abbrev-ref", "HEAD")).toBe(wt.branch);
        expect(wt.branch).toBe(wtName.toLowerCase().replaceAll(" ", "-"));
        expect(git(wt.path, "rev-parse", "HEAD")).toBe(git(repo, "rev-parse", "main"));
        expect(git(repo, "worktree", "list", "--porcelain")).toContain(`worktree ${wt.path}`);

        // A second worktree with the same name: the branch is taken, so it gets the folder's name.
        const again = await page.request.post("/api/spaces", {
          data: { name: `${wtName} 2`, settings: { host: host.name, folder: { kind: "new-worktree", repo } } },
        });
        expect(again.ok(), await again.text()).toBe(true);
        made.push((await again.json()).settings.folder.path);
      } finally {
        for (const p of made) rmSync(p, { recursive: true, force: true });
        if (kind !== "env") {
          // Spaces on the host block deleting it; leave the host, remove its root.
          rmSync(host.root, { recursive: true, force: true });
        }
      }
    });
  }

  test("refusals leave nothing behind: a repo that isn't one, a repo with no main branch, a taken name", async ({
    page,
  }) => {
    const host = await shHost(page);
    try {
      const notRepo = mkdtempSync(join(host.root, "plain-"));
      const r1 = await page.request.post("/api/spaces", {
        data: { name: unique("Bad"), settings: { host: host.name, folder: { kind: "new-worktree", repo: notRepo } } },
      });
      expect(r1.status()).toBeGreaterThanOrEqual(400);
      expect(r1.status()).toBeLessThan(500);

      const empty = (
        await newSpace(page, unique("Empty"), undefined, { host: host.name, folder: { kind: "new-repo" } })
      ).settings.folder?.path as string;
      const r2 = await page.request.post("/api/spaces", {
        data: { name: unique("NoMain"), settings: { host: host.name, folder: { kind: "new-worktree", repo: empty } } },
      });
      expect(r2.status()).toBeGreaterThanOrEqual(400);
      expect(r2.status()).toBeLessThan(500);

      // Outside the host's roots.
      const r3 = await page.request.post("/api/spaces", {
        data: { name: unique("Out"), settings: { host: host.name, folder: { kind: "new-worktree", repo: "/etc" } } },
      });
      expect(r3.status()).toBeGreaterThanOrEqual(400);
      expect(r3.status()).toBeLessThan(500);

      const taken = unique("Taken");
      await newSpace(page, taken, undefined, { host: host.name, folder: { kind: "new-repo" } });
      const r4 = await page.request.post("/api/spaces", {
        data: { name: taken, settings: { host: host.name, folder: { kind: "new-repo" } } },
      });
      expect(r4.status()).toBeGreaterThanOrEqual(400);
      expect(r4.status()).toBeLessThan(500);

      // Only what succeeded is on disk: the plain folder, Empty's repo and Taken's repo.
      const { readdirSync } = await import("node:fs");
      expect(readdirSync(host.root).length).toBe(3);
    } finally {
      rmSync(host.root, { recursive: true, force: true });
    }
  });
});
