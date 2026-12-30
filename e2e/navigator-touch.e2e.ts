import { expect, test } from "@playwright/test";

// On touch the sidebar's names get the room, and the caret and ⋯ stay easy to hit (483).

test.use({ viewport: { width: 1006, height: 1043 }, hasTouch: true, isMobile: true });

test("a space's name isn't cut short while its caret and ⋯ keep a finger's room", async ({ page }, info) => {
  test.skip(info.project.name !== "laptop", "one run is enough: it sets its own size");
  await page.addInitScript(() => {
    localStorage.setItem("meatspace.textSize", "small");
    localStorage.setItem("meatspace.navigatorWidth", "240");
  });
  const name = `Meatspace ${Date.now().toString(36).slice(-1)}`;
  const post = async (data: { name: string; parentId?: string }) => {
    const res = await page.request.post("/api/spaces", { data });
    expect(res.ok()).toBe(true);
    return ((await res.json()) as { id: string }).id;
  };
  const id = await post({ name });
  await post({ name: "Child", parentId: id });
  await page.request.patch(`/api/spaces/${id}`, { data: { settings: { color: "pink" } } });
  await page.goto(`/s/${id}`);

  const nav = page.getByRole("complementary", { name: "Navigator" });
  const text = nav.getByRole("button", { name, exact: true });
  expect(await text.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

  // What a tap along the row's middle reaches: each control's own width, the caret's from just left of its glyph.
  const row = nav.locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  // Below the fold once other tests have left spaces; elementFromPoint sees only what shows.
  await row.scrollIntoViewIfNeeded();
  const widths = await row.evaluate((el) =>
    [".ms-nav-caret", ".ms-row-more"].map((control) => {
      const box = el.getBoundingClientRect();
      let width = 0;
      for (let x = box.left; x < box.right; x++)
        if (document.elementFromPoint(x + 0.5, box.top + box.height / 2)?.closest(control)) width++;
      return width;
    }),
  );
  for (const w of widths) expect(w).toBeGreaterThanOrEqual(36);
  // A near miss past the caret's right edge is still the caret's, not the space's.
  const caret = nav.getByRole("button", { name: `Expand ${name}` });
  const box = await caret.boundingBox();
  if (!box) throw new Error("no caret");
  await page.touchscreen.tap(box.x + box.width + 6, box.y + box.height / 2);
  await expect(nav.getByRole("button", { name: "Child", exact: true })).toBeVisible();
});
