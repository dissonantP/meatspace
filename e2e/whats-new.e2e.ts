import { expect, type Page, test } from "@playwright/test";
import { crashHost, FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const sidebarToggle = (page: Page) => page.getByRole("button", { name: /^Toggle spaces sidebar/ });
const modeToggle = (page: Page) => navigator(page).getByRole("radiogroup", { name: "Navigator mode" });
const row = (page: Page, name: string) => navigator(page).locator(".ms-row", { hasText: name });

async function newSpace(page: Page, name: string, parentId?: string, host = FAKE_HOST) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name,
      ...(parentId && { parentId }),
      settings: { host, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
const prompt = async (page: Page, id: string, text: string) =>
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);

test("What's new lists blocked, crashed and new-updates spaces with why; opening one reviews it", async ({
  page,
}, info) => {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const group = await newSpace(page, `Group ${stamp}`);
  const names = { blocked: `Stuck ${stamp}`, crashed: `Down ${stamp}`, updated: `Done ${stamp}` };
  const ids = {
    blocked: await newSpace(page, names.blocked, group),
    crashed: await newSpace(page, names.crashed, group, crashHost(info.project.name)),
    updated: await newSpace(page, names.updated, group),
  };
  await prompt(page, ids.blocked, "tool");
  await prompt(page, ids.crashed, "crash");
  await prompt(page, ids.updated, "hello");

  await page.goto("/?mode=whats-new");
  await expect(row(page, names.blocked)).toContainText(`blocked · Group ${stamp}`);
  await expect(row(page, names.crashed)).toContainText(`crashed · Group ${stamp}`);
  await expect(row(page, names.updated)).toContainText(`new updates · Group ${stamp}`);

  // The count is the list's length, on the mode toggle and on the sidebar toggle, in either mode.
  // (Other projects' tests share the server, so the list can grow meanwhile.)
  await expectCounts(page);
  await modeToggle(page).getByTitle("Columns", { exact: true }).click();
  await expect(modeToggle(page).locator(".ms-count")).toHaveText(/^\d+$/);
  await modeToggle(page).getByTitle("What's new", { exact: true }).click();

  // A new-updates space opens on its Chat tab, is reviewed and leaves the list.
  await row(page, names.updated).getByRole("button", { name: names.updated }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${ids.updated}/chat`));
  await expect(
    page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Chat" }),
  ).toHaveAttribute("aria-selected", "true");
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`/api/spaces/${ids.updated}`)).json()) as { newUpdates: boolean }).newUpdates,
    )
    .toBe(false);
  if ((page.viewportSize()?.width ?? 0) <= 700) await sidebarToggle(page).click();
  await expect(row(page, names.updated)).toHaveCount(0);
  await expect(row(page, names.blocked)).toBeVisible();
  await expectCounts(page);

  // Closed, the navigator's count stays on its toggle.
  await sidebarToggle(page).click();
  await expect(navigator(page)).toHaveCount(0);
  await expect(sidebarToggle(page).locator(".ms-count")).toHaveText(/^\d+$/);
});

/** The mode toggle and the sidebar toggle both show how many rows What's new lists. */
async function expectCounts(page: Page) {
  await expect(async () => {
    const n = String(await navigator(page).locator(".ms-nav-list .ms-row").count());
    expect(await modeToggle(page).locator(".ms-count").textContent()).toBe(n);
    expect(await sidebarToggle(page).locator(".ms-count").textContent()).toBe(n);
  }).toPass();
}
