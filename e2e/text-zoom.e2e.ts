import { expect, type Page, test } from "@playwright/test";

const rootSize = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
const pageZoom = (page: Page) =>
  page.evaluate(() => ({
    scale: window.visualViewport?.scale ?? 1,
    overflow: document.documentElement.scrollWidth > window.innerWidth,
  }));

const rowHeight = (page: Page) =>
  page.getByRole("button", { name: "Toggle spaces sidebar" }).evaluate((e) => e.getBoundingClientRect().height);

test("Ctrl + and − change only the text size, Ctrl 0 resets, and a reload keeps it", async ({ page }) => {
  await page.goto("/");
  await expect.poll(() => rootSize(page)).toBe("18px");
  const before = await rowHeight(page);
  await page.keyboard.press("Control+Equal");
  await page.keyboard.press("Control+Equal");
  await expect.poll(() => rootSize(page)).toBe("22px");
  // Rows sized in tokens grow with the text.
  expect(await rowHeight(page)).toBeGreaterThan(before);
  expect(await pageZoom(page)).toEqual({ scale: 1, overflow: false });
  await page.reload();
  await expect.poll(() => rootSize(page)).toBe("22px");
  await page.keyboard.press("Control+Minus");
  await expect.poll(() => rootSize(page)).toBe("20px");
  await page.keyboard.press("Control+0");
  await expect.poll(() => rootSize(page)).toBe("18px");
});

test("Ctrl+wheel changes the text size instead of zooming", async ({ page, isMobile }) => {
  test.skip(isMobile, "no wheel on a phone");
  await page.goto("/");
  await page.mouse.move(200, 200);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -100);
  await expect.poll(() => rootSize(page)).toBe("20px");
  await page.mouse.wheel(0, 200);
  await page.keyboard.up("Control");
  await expect.poll(() => rootSize(page)).toBe("16px");
  expect(await pageZoom(page)).toEqual({ scale: 1, overflow: false });
});

test("a pinch changes the text size and never zooms the page", async ({ page, isMobile }) => {
  test.skip(!isMobile, "touch only");
  await page.goto("/");
  await expect.poll(() => rootSize(page)).toBe("18px");
  // Touches keep going to the element the first one landed on: one the first render replaces is out of the page.
  await expect(page.getByRole("tabpanel", { name: "Chat" }).getByRole("textbox", { name: "Message" })).toBeVisible();
  const cdp = await page.context().newCDPSession(page);
  const touch = (type: string, spread: number) =>
    cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints:
        type === "touchEnd"
          ? []
          : [
              { x: 187 - spread, y: 400, id: 0 },
              { x: 187 + spread, y: 400, id: 1 },
            ],
    });
  await touch("touchStart", 40);
  for (const s of [50, 60, 70]) await touch("touchMove", s);
  await touch("touchEnd", 70);
  await expect.poll(() => rootSize(page)).toBe("22px");
  expect(await pageZoom(page)).toEqual({ scale: 1, overflow: false });
  // Any size in between, scaled while the fingers move and set as they lift.
  await touch("touchStart", 100);
  for (const s of [90, 79]) await touch("touchMove", s);
  await expect
    .poll(() => page.evaluate(() => document.querySelectorAll('[style*="scale("]').length))
    .toBeGreaterThan(0);
  expect(await rootSize(page)).toBe("22px");
  await touch("touchEnd", 79);
  await expect.poll(() => rootSize(page)).toBe("17.38px");
  await page.reload();
  await expect.poll(() => rootSize(page)).toBe("17.38px");
});
