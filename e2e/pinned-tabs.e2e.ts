import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";
import { pin, pinRow, unpinAll } from "./pins";

// Task 425: a space's tabs pinned to the top bar, and listed in the sidebar's Pinned mode.
test.skip(!!process.env.MEATSPACE_E2E_URL, "makes fixture folders on the server's own machine");

const made: string[] = [];
test.afterEach(async ({ page }) => {
  await unpinAll(page);
  // Deleted, so their plain names are free for the next run.
  for (const id of made.splice(0)) await page.request.delete(`/api/spaces/${id}`, { headers: await origin(page) });
});
const origin = async (page: Page) => ({ origin: new URL(page.url()).origin });

/** A space with its own folder and a site. */
async function siteSpace(page: Page, name: string, color: string) {
  const path = join(projectsFixture, `pins-${name}-${Date.now().toString(36)}`);
  mkdirSync(path, { recursive: true });
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path }, color } },
  });
  expect(res.status(), await res.text()).toBe(201);
  const { id } = (await res.json()) as { id: string };
  made.push(id);
  expect((await page.request.post(`/api/spaces/${id}/site`, { data: { folder: "site" } })).ok()).toBe(true);
  return { id, name };
}

test("tabs are pinned by their button, and open from the top bar and the sidebar", async ({ page }, info) => {
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`shot-${name}.png`) });
  const phone = (page.viewportSize()?.width ?? 0) <= 700;
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  const row = pinRow(page);
  const first = await siteSpace(page, "Money", "green");
  const second = await siteSpace(page, "Garden", "violet");
  const site = row.getByRole("button", { name: "Money, Site", exact: true });
  const files = row.getByRole("button", { name: "Money, Files", exact: true });
  const other = row.getByRole("button", { name: "Garden, Site", exact: true });
  const opens = row.locator(".ms-pin-open");

  await page.goto(`/s/${first.id}/site`);
  await expect(page.locator("iframe.ms-site-frame")).toBeVisible();
  // Opening a tab doesn't pin it.
  await expect(row).toBeHidden();
  await page.getByRole("button", { name: "Pin Site tab" }).click();
  await expect(site).toBeVisible();
  await page.goto(`/s/${first.id}/files`);
  await page.getByRole("button", { name: "Pin Files tab" }).click();
  await expect(files).toBeVisible();
  await page.goto(`/s/${second.id}/site`);
  await page.getByRole("button", { name: "Pin Site tab" }).click();
  await expect(opens).toHaveCount(3);
  await expect(page.locator("header.ms-topbar")).toHaveCount(1);
  await shot("pins");
  // More than fit on a phone: the strip scrolls, not the page, and the open one is in view.
  await expect(row.locator('[aria-current="page"]')).toBeInViewport();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

  await site.click();
  await expect(page).toHaveURL(new RegExp(`/s/${first.id}/site`));
  await expect(row.locator('[aria-current="page"] .ms-pin-open')).toHaveAccessibleName("Money, Site");

  if (phone) {
    // A long press by touch opens the pin's menu, which stays open on release, without opening the pin or dragging it.
    // Scrolled clear of the top bar's buttons, which the finger would otherwise land on.
    await other.evaluate((node) => node.scrollIntoView({ inline: "center", block: "nearest" }));
    const at = await other.boundingBox();
    const cdp = await page.context().newCDPSession(page);
    const point = { x: (at?.x ?? 0) + 10, y: (at?.y ?? 0) + 10 };
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
    await page.waitForTimeout(700);
    // Headless Chromium starts no drag from a touch as Android does, so ask the pin what it would do with one.
    const dragged = await other.evaluate((node) =>
      node.dispatchEvent(
        new DragEvent("dragstart", { bubbles: true, cancelable: true, dataTransfer: new DataTransfer() }),
      ),
    );
    expect(dragged).toBe(false);
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await expect(page.getByRole("menuitem", { name: "Unpin" })).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`/s/${first.id}/site`));
    await shot("long-press");
    await page.keyboard.press("Escape");
  }

  await other.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Unpin" })).toBeVisible();
  await shot("menu");
  await page.keyboard.press("Escape");

  // Reordered from the keyboard, keeping the focus, and by dragging along the strip.
  await other.press("Alt+Shift+ArrowLeft");
  await expect(opens.nth(1)).toHaveAccessibleName("Garden, Site");
  await expect(other).toBeFocused();
  if (!phone) {
    await other.dragTo(site, { targetPosition: { x: 2, y: 5 } });
    await expect(opens.first()).toHaveAccessibleName("Garden, Site");
    await page.reload();
    await expect(opens.first()).toHaveAccessibleName("Garden, Site");
  }

  // The sidebar's Pinned mode lists the same pins.
  if (phone) await toggle.click();
  const navigator = page.getByRole("complementary", { name: "Navigator" });
  await navigator.getByTitle("Pinned", { exact: true }).click();
  await expect(navigator.locator(".ms-nav-pins .ms-row")).toHaveCount(3);
  await shot("sidebar");
  await navigator.locator(".ms-row", { hasText: "Files" }).getByRole("button", { name: "Money", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${first.id}/files`));
  if (phone) await toggle.click();
  await navigator.getByRole("button", { name: "Unpin Money, Files" }).click();
  await expect(files).toBeHidden();
  await expect(navigator.locator(".ms-nav-pins .ms-row")).toHaveCount(2);

  // A pin change that fails says so until dismissed.
  await page.route("**/api/settings/pins/**", (route) => route.fulfill({ status: 500 }));
  await page.locator(".ms-pin-open").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "Unpin" }).click();
  const dismiss = page.getByRole("button", { name: "Dismiss" });
  await shot("error");
  await dismiss.click();
  await expect(dismiss).toBeHidden();
  await page.unroute("**/api/settings/pins/**");

  await unpinAll(page);
  await expect(row).toBeHidden();
});

test("in Pinned, a pin with a long parent name keeps its own name, and the parent's is cut", async ({ page }, info) => {
  const stamp = Date.now().toString(36).slice(-3);
  const post = async (name: string, parentId?: string) => {
    const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
    const { id } = (await res.json()) as { id: string };
    // Children first, for the clean-up.
    made.unshift(id);
    return id;
  };
  const notes = `Newspapers ${stamp}`;
  for (const parent of ["Home renovation", "Newsletter"])
    await pin(page, await post(notes, await post(`${parent} plans and everything else about it ${stamp}`)));
  await page.goto("/");
  // A sidebar just wide enough not to count as narrow (a phone's is the screen).
  await page.evaluate(() => localStorage.setItem("meatspace.navigatorWidth", "300"));
  await page.goto("/?mode=pinned");
  const rows = page.locator(".ms-nav-pins > .ms-row").filter({ hasText: stamp });
  await expect(rows).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("pinned.png") });
  for (const row of await rows.all()) {
    const name = row.locator(".ms-row-text");
    const cut = (el: Element) => el.scrollWidth > el.clientWidth;
    expect(await name.evaluate(cut)).toBe(false);
    expect(await row.locator(".ms-nav-pin-parent").evaluate(cut)).toBe(true);
    const [box, tab] = [await row.boundingBox(), await row.locator(".ms-nav-pin-tab").boundingBox()];
    const title = await name.boundingBox();
    if (!box || !tab || !title) throw new Error("not shown");
    expect(tab.y).toBeGreaterThanOrEqual(title.y + title.height - 1);
    expect(tab.y + tab.height).toBeLessThanOrEqual(box.y + box.height);
    expect(tab.x + tab.width).toBeLessThanOrEqual(box.x + box.width);
  }
  // The label is part of the row: a click on it opens the space.
  await rows.first().locator(".ms-nav-pin-parent").click({ force: true });
  await expect(page).toHaveURL(/\/s\//);
});
