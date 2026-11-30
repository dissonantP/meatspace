import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for tasks 194 (the navigator dragged very narrow, on mouse and touch) and 198 (Restart agent in the
// space's ⋯ menu).

test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const stamp = () => Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 4);
const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const replies = (page: Page) => chat(page).locator(".ms-chat-agent");
const row = (page: Page, name: string) =>
  navigator(page)
    .locator(".ms-nav-list .ms-row")
    .filter({ has: page.getByRole("button", { name, exact: true }) });
const header = (page: Page, name: string) => page.getByRole("region", { name, exact: true });
const stateOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;

async function newSpace(page: Page, name: string, opts: { parentId?: string; settings?: object } = {}) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name,
      ...(opts.parentId && { parentId: opts.parentId }),
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER }, ...opts.settings },
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
async function say(page: Page, text: string) {
  await chat(page)
    .getByRole("textbox", { name: /^Message/ })
    .fill(text);
  await page.keyboard.press("Control+Enter");
}
async function restartFromHeader(page: Page, name: string) {
  await header(page, name).getByRole("button", { name: "More" }).first().click();
  await page.getByRole("menuitem", { name: "Restart agent" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Restart", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden({ timeout: 15_000 });
}
/** Opens the space with the navigator at its narrowest (a saved width below the minimum is clamped). */
async function openNarrow(page: Page, id: string, mode: string) {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("meatspace.navigatorWidth", "10"));
  await page.goto(`/s/${id}?mode=${mode}`);
}

for (const touch of [false, true])
  test.describe(`194 at the narrowest, ${touch ? "touch" : "mouse"}`, () => {
    test.use({ hasTouch: touch, viewport: { width: 1440, height: 900 } });
    test.beforeEach(({ page: _ }, info) =>
      test.skip(info.project.name !== "laptop", "one project; the size is set here"),
    );

    test("Folders keeps the tree; a name opens its space, its chevron (and on touch the indent) toggles; width kept on reload", async ({
      page,
    }) => {
      const s = stamp();
      const [P, C] = [`Parent ${s}`, `Child ${s}`];
      const parent = await newSpace(page, P);
      const child = await newSpace(page, C, { parentId: parent });
      await openNarrow(page, child, "folders");
      const width = (await navigator(page).boundingBox())?.width ?? 0;
      // Other tests' spaces may push the pair down the list.
      await row(page, C).scrollIntoViewIfNeeded();
      expect(width).toBeLessThan(120);
      await page.reload();
      expect((await navigator(page).boundingBox())?.width).toBe(width);
      await row(page, C).scrollIntoViewIfNeeded();

      // The child is a level in from its parent, and names have most of the row; cut names have a tooltip.
      const [up, down] = [
        await row(page, P).getByRole("button", { name: P, exact: true }).boundingBox(),
        await row(page, C).getByRole("button", { name: C, exact: true }).boundingBox(),
      ];
      expect((down?.x ?? 0) - (up?.x ?? 0)).toBeGreaterThan(4);
      expect((up?.width ?? 0) / width).toBeGreaterThan(0.6);
      await expect(row(page, P).getByRole("button", { name: P, exact: true })).toHaveAttribute("title", P);

      // Tapping or clicking a parent's name, even at its left edge, opens it rather than folding it.
      const name = await row(page, P).getByRole("button", { name: P, exact: true }).boundingBox();
      if (!name) throw new Error("no name");
      const at = { x: name.x + 2, y: name.y + name.height / 2 };
      if (touch) await page.touchscreen.tap(at.x, at.y);
      else await page.mouse.click(at.x, at.y);
      await expect(page).toHaveURL(new RegExp(`/s/${parent}`));
      await expect(row(page, C)).toBeVisible();

      const chevron = row(page, P).getByRole("button", { name: `Collapse ${P}` });
      await chevron.click();
      await expect(row(page, C)).toHaveCount(0);
      if (touch) {
        // On touch the chevron's target reaches into the indent left of it.
        await row(page, P).scrollIntoViewIfNeeded();
        const box = await row(page, P)
          .getByRole("button", { name: `Expand ${P}` })
          .boundingBox();
        if (!box) throw new Error("no chevron");
        await page.touchscreen.tap(box.x - 4, box.y + box.height / 2);
      } else
        await row(page, P)
          .getByRole("button", { name: `Expand ${P}` })
          .click();
      await expect(row(page, C)).toBeVisible();
    });

    test("⋯ shows on the row you're on and opens its menu; What's new puts the reason under the name", async ({
      page,
    }) => {
      const s = stamp();
      const [P, C] = [`Blk ${s}`, `Leaf ${s}`];
      const parent = await newSpace(page, P, { settings: { permissionMode: "default" } });
      const child = await newSpace(page, C, { parentId: parent });
      await page.request.post(`/api/spaces/${parent}/agent/prompt`, { data: { text: "tool" } });
      await expect.poll(() => stateOf(page, parent)).toBe("blocked");
      await openNarrow(page, child, "folders");
      // The blocked parent's state shows on its chevron.
      await expect(row(page, P).getByRole("img", { name: "blocked" })).toBeVisible();
      if (!touch) {
        await page.mouse.move(900, 400);
        await expect(row(page, P).getByRole("button", { name: "More" })).toBeHidden();
        await row(page, P).hover();
        await row(page, P).getByRole("button", { name: "More" }).click();
        await expect(page.getByRole("menuitem", { name: "Rename" })).toBeVisible();
        await page.keyboard.press("Escape");
      }
      await page.goto(`/s/${child}?mode=whats-new`);
      const entry = row(page, P);
      await expect(entry.locator(".ms-wn-why")).toContainText("blocked");
      const [n, why] = [
        await entry.getByRole("button", { name: P, exact: true }).boundingBox(),
        await entry.locator(".ms-wn-why").boundingBox(),
      ];
      expect((why?.y ?? 0) >= (n?.y ?? 0) + (n?.height ?? 0) - 1).toBe(true);
      await page.request.post(`/api/spaces/${parent}/agent/cancel`);
    });
  });

test.describe("198 Restart agent", () => {
  test.beforeEach(({ page: _ }, info) => test.skip(!["laptop", "phone"].includes(info.project.name)));

  test("restarts an idle agent from the space's ⋯ menu, keeping the chat; Cancel leaves it be", async ({ page }) => {
    const name = `Restart ${stamp()}`;
    const id = await newSpace(page, name);
    await page.goto(`/s/${id}`);
    await say(page, "hello there");
    await expect(replies(page).last()).toHaveText("echo: hello there");
    await header(page, name).getByRole("button", { name: "More" }).first().click();
    await page.getByRole("menuitem", { name: "Restart agent" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await restartFromHeader(page, name);
    await expect(replies(page).first()).toHaveText("echo: hello there");
    expect(await stateOf(page, id)).toBe("idle");
    await say(page, "again");
    await expect(replies(page).last()).toHaveText("echo: again");
    await page.reload();
    await expect(replies(page)).toHaveText(["echo: hello there", "echo: again"]);
  });

  test("not offered while working or blocked (the server refuses too); a sleeping agent restarts", async ({
    page,
  }, info) => {
    test.skip(info.project.name !== "laptop");
    const name = `Busy ${stamp()}`;
    const id = await newSpace(page, name, { settings: { permissionMode: "default" } });
    await page.goto(`/s/${id}`);
    for (const [text, state] of [
      ["wait", "working"],
      ["tool", "blocked"],
    ] as const) {
      await say(page, text);
      await expect.poll(() => stateOf(page, id)).toBe(state);
      await header(page, name).getByRole("button", { name: "More" }).first().click();
      await expect(page.getByRole("menuitem", { name: "New conversation" })).toBeVisible();
      await expect(page.getByRole("menuitem", { name: "Restart agent" })).toHaveCount(0);
      await page.keyboard.press("Escape");
      expect((await page.request.post(`/api/spaces/${id}/agent/restart`)).status()).toBe(409);
      await page.request.post(`/api/spaces/${id}/agent/cancel`);
      await expect.poll(() => stateOf(page, id)).not.toBe(state);
    }

    const sleepy = `Sleepy ${stamp()}`;
    const id2 = await newSpace(page, sleepy);
    await page.goto(`/s/${id2}`);
    await say(page, "hi");
    await expect(replies(page).last()).toHaveText("echo: hi");
    const agent = (await (await page.request.get(`/api/spaces/${id2}/agent`)).json()) as { id: string };
    expect((await page.request.post(`/api/agents/sessions/${agent.id}/sleep`)).ok()).toBe(true);
    await restartFromHeader(page, sleepy);
    const after = (await (await page.request.get(`/api/spaces/${id2}/agent`)).json()) as { state: string };
    expect(after.state).toBe("idle");
    await say(page, "again");
    await expect(replies(page)).toHaveText(["echo: hi", "echo: again"]);
  });

  test("picks up the role's instructions as they are now, and the space's current role", async ({ page }) => {
    const s = stamp();
    const [a, b] = [`qa198a${s}`, `qa198b${s}`];
    await page.request.post("/api/roles", { data: { id: a, name: a, prompt: "ROLE-A" } });
    await page.request.post("/api/roles", { data: { id: b, name: b, prompt: "ROLE-B" } });
    const name = `Roles ${s}`;
    const id = await newSpace(page, name, { settings: { role: a } });
    await page.goto(`/s/${id}`);
    await say(page, "role");
    await expect(replies(page).last()).toContainText("ROLE-A");

    const got = await page.request.get(`/api/roles/${a}`);
    await page.request.put(`/api/roles/${a}`, {
      data: { ...(await got.json()), prompt: "ROLE-A2" },
      headers: { "If-Match": got.headers().etag ?? "" },
    });
    await restartFromHeader(page, name);
    await say(page, "role");
    await expect(replies(page).last()).toContainText("ROLE-A2");

    const space = (await (await page.request.get(`/api/spaces/${id}`)).json()) as { settings: object };
    await page.request.patch(`/api/spaces/${id}`, { data: { settings: { ...space.settings, role: b } } });
    await restartFromHeader(page, name);
    await say(page, "role");
    await expect(replies(page).last()).toContainText("ROLE-B");
  });
});
