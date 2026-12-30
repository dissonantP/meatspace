import { expect, type Page, type TestInfo, test } from "@playwright/test";

// The navigator dragged narrow (194): names keep the room, its modes are icons.

test.skip(({ viewport }) => (viewport?.width ?? 0) <= 700, "on a phone the navigator takes the whole screen");

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });

async function dragTo(page: Page, x: number) {
  const box = await navigator(page).locator(".ms-nav-grab").boundingBox();
  if (!box) throw new Error("no edge");
  // Taken by the panel's own edge, which then stays under the pointer.
  const at = await navigator(page).boundingBox();
  await page.mouse.move((at?.x ?? 0) + (at?.width ?? 0), box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("meatspace.navigatorWidth"));
});

test("the modes are icons, named for their tooltip and a screen reader", async ({ page }) => {
  await page.reload();
  const modes = navigator(page).getByRole("radiogroup", { name: "Navigator mode" });
  for (const name of ["Folders", "Pinned"]) await expect(modes.getByRole("radio", { name })).toHaveCount(1);
  await expect(modes).not.toContainText("Pinned");
  await modes.getByTitle("Pinned", { exact: true }).click();
  await expect(modes.getByRole("radio", { name: "Pinned" })).toBeChecked();
});

test("dragged narrow, a space's name fits; its ⋯ shows on the row you're on; the search drops its hint", async ({
  page,
}, info) => {
  const name = `Meatspace ${Date.now().toString(36).slice(-3)}`;
  const res = await page.request.post("/api/spaces", { data: { name } });
  expect(res.ok()).toBe(true);
  const { id } = (await res.json()) as { id: string };
  await page.goto(`/s/${id}`);
  const left = (await navigator(page).boundingBox())?.x ?? 0;
  await dragTo(page, left + 200);
  await expect.poll(async () => Math.round((await navigator(page).boundingBox())?.width ?? 0)).toBe(200);
  await page.screenshot({ path: info.outputPath("narrow.png") });

  const row = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  const text = row.getByRole("button", { name, exact: true });
  // Not cut short: all of it fits in the row.
  expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // Home, not the open space or hovered, has no ⋯ taking room; hovered, it shows.
  const home = navigator(page).locator(".ms-row", { has: page.getByRole("button", { name: "Home", exact: true }) });
  await page.mouse.move(800, 400);
  await expect(home.getByRole("button", { name: "More" })).toBeHidden();
  await home.hover();
  await expect(home.getByRole("button", { name: "More" })).toBeVisible();

  await expect(navigator(page).locator(".ms-search kbd")).toBeHidden();
  // Widened again, the hint is back.
  await dragTo(page, left + 320);
  await expect(navigator(page).locator(".ms-search kbd")).toBeVisible();
});

/** A parent and its child in a navigator dragged as narrow as it goes. */
async function narrowest(page: Page, info: TestInfo) {
  const stamp = Date.now().toString(36).slice(-3);
  const post = async (name: string, parentId?: string) => {
    const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
    return ((await res.json()) as { id: string }).id;
  };
  const parent = await post(`Herdr ${stamp}`);
  const child = await post(`Meat ${stamp}`, parent);
  await page.goto(`/s/${child}`);
  const nav = navigator(page);
  await nav.getByRole("radiogroup", { name: "Navigator mode" }).getByTitle("Folders", { exact: true }).click();
  await dragTo(page, ((await nav.boundingBox())?.x ?? 0) + 20);
  const width = (await nav.boundingBox())?.width ?? 0;
  expect(width).toBeLessThan(120);
  await page.screenshot({ path: info.outputPath("compact.png") });

  const name = (n: string) => nav.getByRole("button", { name: n, exact: true });
  const expand = nav.getByRole("button", { name: `Expand Herdr ${stamp}` });
  if (await expand.isVisible()) await expand.click();
  await expect(name(`Meat ${stamp}`)).toBeVisible();
  return { name, stamp, width };
}

test("as narrow as it goes, Folders still shows the tree and the child sits a level in", async ({ page }, info) => {
  const { name, stamp } = await narrowest(page, info);
  const [up, down] = [await name(`Herdr ${stamp}`).boundingBox(), await name(`Meat ${stamp}`).boundingBox()];
  // The child sits a level in from its parent.
  expect((down?.x ?? 0) - (up?.x ?? 0)).toBeGreaterThan(4);
});

// A real fault (task 551's log): at the narrowest width, names read "Me…". Drop `fail` once fixed.
test.fail("as narrow as it goes, names have most of the row", async ({ page }, info) => {
  const { name, stamp, width } = await narrowest(page, info);
  const down = await name(`Meat ${stamp}`).boundingBox();
  // Its name has most of the row, not the slots around it.
  expect((down?.width ?? 0) / width).toBeGreaterThan(0.5);
});
