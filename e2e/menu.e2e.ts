import { expect, type Locator, type Page, test } from "@playwright/test";

async function openComponents(page: Page) {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Menu", exact: true })).toBeVisible();
}

/** Whether `el` lies wholly inside the viewport, and nothing clips or covers it at its corners. */
async function fullyVisible(page: Page, el: Locator) {
  const box = await el.boundingBox();
  const size = page.viewportSize();
  if (!box || !size) return false;
  const inside = box.x >= 0 && box.y >= 0 && box.x + box.width <= size.width && box.y + box.height <= size.height;
  const corners = await el.evaluate((m) => {
    const r = m.getBoundingClientRect();
    const points = [
      [r.left + 1, r.top + 1],
      [r.right - 1, r.top + 1],
      [r.left + 1, r.bottom - 1],
      [r.right - 1, r.bottom - 1],
    ];
    return points.every(([x, y]) => m.contains(document.elementFromPoint(x, y)));
  });
  return inside && corners;
}

const menuNamed = (page: Page, name: string) => page.getByRole("menu", { name });

test.describe("desktop", () => {
  test.skip(({ isMobile }) => isMobile, "the phone gets a sheet");

  test("the menu opens at its button; arrows move, Enter picks, Esc and Tab close and give focus back", async ({
    page,
  }, info) => {
    await openComponents(page);
    const button = page.getByRole("button", { name: "Meatspace menu" });
    const menu = menuNamed(page, "Meatspace menu");
    await expect(button).toHaveAttribute("aria-haspopup", "menu");
    // With room below, wherever the page above it has pushed it (the edges are the next test's).
    await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await button.click();
    await expect(menu).toBeVisible();
    await expect(button).toHaveAttribute("aria-expanded", "true");
    // Just below the button, lined up with its left edge, once it has followed any scroll the click made.
    await expect
      .poll(async () => {
        const b = await button.boundingBox();
        const m = await menu.boundingBox();
        const ok = m && b && Math.abs(m.x - b.x) < 1 && m.y >= b.y + b.height && m.y - (b.y + b.height) < b.height;
        return ok ? "placed" : JSON.stringify({ button: b, menu: m, viewport: page.viewportSize() });
      })
      .toBe("placed");
    await page.screenshot({ path: info.outputPath("menu.png") });

    await expect(page.getByRole("menuitem", { name: "New subspace" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Settings" })).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await expect(page.getByRole("menuitem", { name: "Delete" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "New subspace" })).toBeFocused();
    await page.keyboard.press("End");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await expect(menu).toBeHidden();
    await expect(page.getByText("Picked: Move to… on Meatspace")).toBeVisible();
    await expect(button).toBeFocused();
    await expect(button).toHaveAttribute("aria-expanded", "false");

    await page.keyboard.press("Enter");
    await expect(menu).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toBeHidden();
    await expect(button).toBeFocused();

    await page.keyboard.press("Enter");
    // Focus moves in once it's placed; a Tab before then is still on the button.
    await expect(page.getByRole("menuitem", { name: "New subspace" })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(menu).toBeHidden();

    // A click outside closes it, and so does the button.
    await button.click();
    await page.getByRole("heading", { name: "Menu", exact: true }).click();
    await expect(menu).toBeHidden();
    await button.click();
    await button.click();
    await expect(menu).toBeHidden();
  });

  test("next to each edge of the window the menu stays fully visible", async ({ page }) => {
    await openComponents(page);
    for (const name of ["Meatspace menu", "Server menu"]) {
      const button = page.getByRole("button", { name });
      const menu = menuNamed(page, name);
      for (const block of ["start", "end"] as const) {
        await button.evaluate((el, block) => el.scrollIntoView({ block }), block);
        await button.click();
        await expect(menu).toBeVisible();
        // Polled, like the first test's check: it follows its button once fonts load or the click scrolls.
        await expect
          .poll(async () => {
            const b = await button.boundingBox();
            const m = await menu.boundingBox();
            if (!m || !b) return "no box";
            // Below the button at the top of the window, above it at the bottom.
            const side = block === "start" ? m.y >= b.y + b.height : m.y + m.height <= b.y;
            // At the window's right edge it lines up with the button's right edge instead of its left.
            const edge =
              name === "Server menu" ? Math.abs(m.x + m.width - (b.x + b.width)) < 1 : Math.abs(m.x - b.x) < 1;
            const ok = side && edge && (await fullyVisible(page, menu));
            return ok ? "placed" : JSON.stringify({ button: b, menu: m, viewport: page.viewportSize() });
          }, `${name} at the ${block}`)
          .toBe("placed");
        await page.keyboard.press("Escape");
      }
    }
  });

  test("a row's menu isn't clipped by its scrolling list, and its ⋯ stays shown while open", async ({ page }) => {
    await openComponents(page);
    const row = page.locator(".ms-row", { hasText: "Notes on the reporting" });
    // Its list ends right under it, so the menu has to reach past the list.
    await row.evaluate((el) => {
      const list = el.parentElement as HTMLElement;
      list.style.height = `${el.getBoundingClientRect().bottom - list.getBoundingClientRect().top}px`;
      el.scrollIntoView({ block: "center" });
    });
    await row.hover();
    const more = row.getByRole("button", { name: "More" });
    await more.click();
    const menu = page.getByRole("menu", { name: "More" });
    await expect(menu).toBeVisible();
    expect(await fullyVisible(page, menu)).toBe(true);
    // It reaches past the bottom of the list it's in (the Notes row, centred, is near the list's end).
    const list = await page.locator(".cp-rows").first().boundingBox();
    const m = await menu.boundingBox();
    expect(m && list && m.y + m.height > list.y + list.height).toBe(true);
    await page.mouse.move(0, 0);
    expect(await more.evaluate((e) => getComputedStyle(e).opacity)).toBe("1");
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByText("Opened: nothing yet · Delete on Notes")).toBeVisible();
  });

  test("after hovering an item, the arrow keys move the one marked item on", async ({ page }) => {
    await openComponents(page);
    await page.getByRole("button", { name: "Meatspace menu" }).click();
    await page.getByRole("menuitem", { name: "Settings" }).hover();
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "Delete" })).toBeFocused();
    const menuBg = await page.getByRole("menu").evaluate((e) => getComputedStyle(e).backgroundColor);
    const marked = await page
      .getByRole("menuitem")
      .evaluateAll(
        (els, bg) =>
          els
            .filter((e) => !["rgba(0, 0, 0, 0)", bg].includes(getComputedStyle(e).backgroundColor))
            .map((e) => e.textContent),
        menuBg,
      );
    expect(marked).toEqual(["Delete"]);
  });

  test("Delete is in the danger color", async ({ page }) => {
    await openComponents(page);
    await page.getByRole("button", { name: "Meatspace menu" }).click();
    const color = (name: string) => page.getByRole("menuitem", { name }).evaluate((e) => getComputedStyle(e).color);
    const danger = await page
      .locator(".ms")
      .first()
      .evaluate((e) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--danger)";
        e.append(probe);
        const c = getComputedStyle(probe).color;
        probe.remove();
        return c;
      });
    expect(await color("Delete")).toBe(danger);
    expect(await color("Settings")).not.toBe(danger);
  });
});

test.describe("phone", () => {
  test.skip(({ isMobile }) => !isMobile, "a sheet only on the phone");

  test("the menu is a bottom sheet over the overlay; a tap picks, a tap outside closes", async ({ page }, info) => {
    await openComponents(page);
    const button = page.getByRole("button", { name: "Server menu" });
    const menu = menuNamed(page, "Server menu");
    await button.tap();
    await expect(menu).toBeVisible();
    const m = await menu.boundingBox();
    const size = page.viewportSize();
    expect(m && size && m.x === 0 && Math.abs(m.width - size.width) < 1).toBe(true);
    expect(m && size && Math.abs(m.y + m.height - size.height) < 1).toBe(true);
    await page.screenshot({ path: info.outputPath("menu-sheet.png") });
    await page.getByRole("menuitem", { name: "Settings" }).tap();
    await expect(menu).toBeHidden();
    await expect(page.getByText("Picked: Settings on Server")).toBeVisible();

    await button.tap();
    await expect(menu).toBeVisible();
    await page.touchscreen.tap(10, 10);
    await expect(menu).toBeHidden();
  });

  test("sideways, the menu is still a sheet with every item in view", async ({ page }) => {
    await page.setViewportSize({ width: 844, height: 390 });
    await openComponents(page);
    const button = page.getByRole("button", { name: "Meatspace menu" });
    await button.evaluate((el) => el.scrollIntoView({ block: "center" }));
    await button.tap();
    const menu = menuNamed(page, "Meatspace menu");
    await expect(menu).toBeVisible();
    const m = await menu.boundingBox();
    // The window's own height: a phone zooms out to fit a page wider than its screen.
    const height = await page.evaluate(() => innerHeight);
    expect(m && m.x === 0 && Math.abs(m.y + m.height - height) < 1).toBe(true);
    expect(await fullyVisible(page, page.getByRole("menuitem", { name: "Delete" }))).toBe(true);
  });
});
