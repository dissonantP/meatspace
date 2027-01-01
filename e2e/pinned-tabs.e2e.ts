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

test("a long parent is cut before a pin's own name, and hovering a narrow row keeps its height", async ({
  page,
}, info) => {
  const stamp = Date.now().toString(36).slice(-3);
  const post = async (name: string, parentId?: string) => {
    const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
    const { id } = (await res.json()) as { id: string };
    // Children first, for the clean-up.
    made.unshift(id);
    return id;
  };
  const notes = `Budget ${stamp}`;
  const parents = ["Home renovation", "Newsletter"].map((p) => `${p} plans and everything else about it ${stamp}`);
  for (const parent of parents) await pin(page, await post(notes, await post(parent)));
  await page.goto("/");
  const pins = pinRow(page).locator(".ms-pin-open").filter({ hasText: stamp });
  await expect(pins).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("top-bar.png") });
  const cut = (el: Element) => el.scrollWidth > el.clientWidth;
  for (const [i, open] of (await pins.all()).entries()) {
    // To the fraction: a name clipped by less than a pixel still ends in "…".
    const clipped = await open.locator(".ms-pin-name").evaluate((el) => {
      const text = document.createRange();
      text.selectNodeContents(el);
      return text.getBoundingClientRect().width - el.getBoundingClientRect().width;
    });
    expect(clipped).toBeLessThan(0.02);
    expect(await open.locator(".ms-pin-parent").evaluate(cut)).toBe(true);
    await expect(open).toHaveAttribute("title", `${parents[i]} / ${notes}, Chat`);
  }

  // A name that needs the whole label leaves no stub of its parent: the parent goes out of sight.
  const long = `A rather long space name of its very own ${stamp}`;
  for (const parent of ["Garden", "Kitchen"]) await pin(page, await post(long, await post(`${parent} ${stamp}`)));
  await page.reload();
  const longPin = pinRow(page).locator(".ms-pin-open").filter({ hasText: long }).first();
  const [name, parent] = [longPin.locator(".ms-pin-name"), longPin.locator(".ms-pin-parent")];
  // The name is cut at its own cap, and the parent keeps a few letters beside it where the strip has room.
  expect(await name.evaluate(cut)).toBe(true);
  if ((page.viewportSize()?.width ?? 0) > 700) expect((await parent.boundingBox())?.width).toBeGreaterThan(20);
  for (const id of made.slice(0, 4)) await page.request.delete(`/api/spaces/${id}`, { headers: await origin(page) });
  made.splice(0, 4);

  // Short names, parent included, show whole and leave no empty room, at the narrowest phone too.
  for (const parent of ["Me", "We"]) await pin(page, await post("Notes", await post(parent)));
  const size = page.viewportSize();
  await page.setViewportSize({ width: 320, height: size?.height ?? 800 });
  await page.reload();
  const short = pinRow(page).locator(".ms-pin-open").filter({ hasText: "Notes" });
  await expect(short).toHaveCount(2);
  for (const open of await short.all()) {
    const [label, own, its] = await Promise.all(
      [".ms-pin-label", ".ms-pin-name", ".ms-pin-parent"].map((part) => open.locator(part).boundingBox()),
    );
    if (!label || !own || !its) throw new Error("not shown");
    expect(its.y).toBe(own.y);
    expect(label.x + label.width - (its.x + its.width)).toBeLessThan(1);
    // Cut only if the pin already takes all of the strip, which the top bar's counts can leave very narrow.
    const [pin, strip] = await Promise.all([open.boundingBox(), pinRow(page).boundingBox()]);
    if ((pin?.width ?? 0) < (strip?.width ?? 0) - 3)
      expect(await open.locator(".ms-pin-parent").evaluate(cut)).toBe(false);
  }
  await page.screenshot({ path: info.outputPath("short.png") });
  const empty = (open: Element) => {
    const end = open.querySelector(".ms-pin-label")?.getBoundingClientRect().right ?? 0;
    return open.getBoundingClientRect().right - end - Number.parseFloat(getComputedStyle(open).paddingRight);
  };
  for (const open of await pinRow(page).locator(".ms-pin-open").all())
    expect(await open.evaluate(empty)).toBeLessThan(1);
  if (size) await page.setViewportSize(size);
  for (const id of made.splice(0, 4)) await page.request.delete(`/api/spaces/${id}`, { headers: await origin(page) });

  if ((page.viewportSize()?.width ?? 0) <= 700) return;
  const rows = page.locator(".ms-nav-pins > .ms-row").filter({ hasText: stamp });
  for (const width of [110, 150, 180, 200, 230, 250]) {
    await page.evaluate((w) => localStorage.setItem("meatspace.navigatorWidth", String(w)), width);
    await page.goto("/?mode=pinned");
    await expect(rows).toHaveCount(2);
    for (const row of await rows.all()) {
      await page.mouse.move(600, 600);
      const height = (await row.boundingBox())?.height;
      await row.hover();
      await expect(row.locator(".ms-row-more")).toBeVisible();
      expect((await row.boundingBox())?.height, `at ${width}px`).toBe(height);
    }
    await page.screenshot({ path: info.outputPath(`hover-${width}.png`) });
  }
});

test("a space with a pin is marked in the sidebar tree, its row and name staying put", async ({ page }, info) => {
  const stamp = Date.now().toString(36).slice(-3);
  const phone = (page.viewportSize()?.width ?? 0) <= 700;
  const res = await page.request.post("/api/spaces", { data: { name: `Marked space with a long name ${stamp}` } });
  const { id } = (await res.json()) as { id: string };
  made.push(id);
  const row = page.locator(".ms-nav-tree .ms-row").filter({ hasText: stamp });
  const mark = row.getByRole("img", { name: "Pinned" });
  for (const width of phone ? [undefined] : [96, 150, 260]) {
    await page.goto("/");
    if (width) await page.evaluate((w) => localStorage.setItem("meatspace.navigatorWidth", String(w)), width);
    await page.goto("/?mode=folders");
    await expect(row).toBeVisible();
    await expect(mark).toHaveCount(0);
    // The row and where the name starts; a long name may be cut a little sooner.
    const boxes = async () => {
      const name = await row.locator(".ms-row-open").boundingBox();
      return [await row.boundingBox(), name?.x, name?.y, name?.height];
    };
    const before = await boxes();
    await pin(page, id, "chat");
    await pin(page, id, "files");
    await expect(mark).toHaveCount(1);
    expect(await boxes()).toEqual(before);
    await page.screenshot({ path: info.outputPath(`mark-${width ?? "phone"}.png`) });
    if (width) {
      // An offline machine's mark, wherever the name's length puts it, keeps clear of the pin's.
      await page.route("**/api/spaces", async (route) => {
        const json = await (await route.fetch()).json();
        const away = (n: { id: string; offlineHost?: string; children?: (typeof n)[] }) => {
          if (n.id === id) n.offlineHost = "elsewhere";
          n.children?.forEach(away);
        };
        away(json);
        await route.fulfill({ json });
      });
      await page.reload();
      const [a, b] = [await mark.boundingBox(), await row.locator(".ms-offline .i").boundingBox()];
      if (!a || !b) throw new Error("not shown");
      expect(b.x + b.width).toBeLessThanOrEqual(a.x + 1);
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }
    await page.request.delete(`/api/settings/pins/${id}/chat`, { headers: await origin(page) });
    await page.reload();
    await expect(mark).toHaveCount(1);
    await unpinAll(page);
    await expect(mark).toHaveCount(0);
  }
});
