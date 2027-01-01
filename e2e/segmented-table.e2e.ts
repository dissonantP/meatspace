import { expect, type Locator, type Page, test } from "@playwright/test";

async function openComponents(page: Page) {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  const root = page.locator(".ms.cp");
  await expect(root).toBeVisible();
  return root;
}

const section = (root: Locator, title: string) =>
  root.locator(".cp-section", { has: root.page().getByRole("heading", { name: title, exact: true }) });

const fits = (el: Locator) => el.evaluate((e) => e.scrollWidth <= e.clientWidth);
// The label's visible content sits inside its padding (a shrunk segment lets text run into it).
const fitsInPadding = (el: Locator) =>
  el.evaluate((e) => {
    const s = getComputedStyle(e);
    const box = e.getBoundingClientRect();
    const parts = [...e.children].map((c) => c.getBoundingClientRect()).filter((r) => r.width > 0);
    return (
      Math.min(...parts.map((r) => r.left)) >= box.left + Number.parseFloat(s.paddingLeft) - 0.5 &&
      Math.max(...parts.map((r) => r.right)) <= box.right - Number.parseFloat(s.paddingRight) + 0.5
    );
  });
const pageFits = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
const background = (el: Locator) => el.evaluate((e) => getComputedStyle(e).backgroundColor);

test("Segmented control: switch with mouse and keyboard, the selected segment filled", async ({ page }, info) => {
  const root = await openComponents(page);
  const seg = section(root, "Segmented control");
  await seg.scrollIntoViewIfNeeded();
  const mode = seg.getByRole("radiogroup", { name: "Navigator mode" });
  const value = seg.getByTestId("segmented-value");
  const segment = (name: string) => mode.locator("label", { hasText: name });
  const filled = await root.evaluate((el) => {
    const probe = el.appendChild(document.createElement("i"));
    probe.style.color = "var(--hl)";
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  });

  await expect(mode.getByRole("radio", { name: "Columns" })).toBeChecked();
  expect(await background(segment("Columns"))).toBe(filled);
  expect(await background(segment("Folders"))).not.toBe(filled);
  // What's new carries a count pill.
  await expect(segment("What's new").locator(".ms-count")).toHaveText("3");

  // Mouse.
  await segment("What's new").click();
  await expect(mode.getByRole("radio", { name: /What's new/ })).toBeChecked();
  await expect(value).toHaveText("new, docs");
  expect(await background(segment("What's new"))).toBe(filled);
  expect(await background(segment("Columns"))).not.toBe(filled);

  // Keyboard: one Tab stop, arrows move the choice.
  await mode.getByRole("radio", { name: /What's new/ }).focus();
  await page.keyboard.press("ArrowLeft");
  await expect(value).toHaveText("folders, docs");
  await expect(mode.getByRole("radio", { name: "Folders" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(seg.getByRole("radiogroup", { name: "Files view" }).getByRole("radio", { name: "Docs" })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(value).toHaveText("folders, site");

  // Nothing cut off.
  for (const label of await seg.locator(".ms-seg-label").all())
    expect(await fits(label), await label.textContent()).toBe(true);
  expect(await pageFits(page)).toBe(true);
  await seg.screenshot({ path: info.outputPath("segmented.png") });
});

test("Table: rows open, the trailing action fires alone, and nothing is cut off", async ({ page }, info) => {
  const root = await openComponents(page);
  const table = section(root, "Table");
  await table.scrollIntoViewIfNeeded();
  const event = table.getByTestId("table-event");
  const row = table.getByRole("row", { name: "Edit Nightly backup" });

  // Columns line up: every cell in a column starts at the same x.
  const xs = await table
    .locator("tr")
    .evaluateAll((rows) => rows.map((r) => [...r.children].map((c) => Math.round(c.getBoundingClientRect().left))));
  for (const r of xs) expect(r).toEqual(xs[0]);
  // Icon columns are square slots, so every row is as tall as a slot is wide.
  for (const slot of await table.locator("td.ms-tcol-slot").all()) {
    const box = await slot.boundingBox();
    // The row's hairline is the one pixel between them.
    expect(Math.abs((box?.width ?? 0) - (box?.height ?? 0))).toBeLessThanOrEqual(1);
  }

  await row.getByText("Nightly backup").click();
  await expect(event).toHaveText("opened Nightly backup");
  await row.getByRole("button", { name: "Run Nightly backup now" }).click();
  await expect(event).toHaveText("ran Nightly backup");

  // Keyboard: Enter on a row opens it; Enter on the action runs only the action.
  await table.getByRole("row", { name: "Edit Morning digest" }).focus();
  await page.keyboard.press("Enter");
  await expect(event).toHaveText("opened Morning digest");
  await table.getByRole("button", { name: "Run Morning digest now" }).focus();
  await page.keyboard.press("Enter");
  await expect(event).toHaveText("ran Morning digest");

  // Nothing is cut off at the table's edge and the page doesn't scroll sideways.
  const wrap = table.locator(".ms-table");
  expect(await fits(wrap)).toBe(true);
  const [w, t] = await Promise.all([wrap.boundingBox(), table.locator("table").boundingBox()]);
  expect((t?.x ?? 0) + (t?.width ?? 0)).toBeLessThanOrEqual((w?.x ?? 0) + (w?.width ?? 0) + 0.5);
  await expect(row.getByRole("button", { name: "Run Nightly backup now" })).toBeInViewport();
  expect(await pageFits(page)).toBe(true);
  await table.screenshot({ path: info.outputPath("table.png") });
});

// Each project checks its own width; the phone also turned sideways, and the laptop also at 960px.
const extraWidths: Record<string, { width: number; height: number }[]> = {
  phone: [{ width: 844, height: 390 }],
  laptop: [{ width: 960, height: 900 }],
};

test("Table, segmented control and radio options fit at every text size", async ({ page }, info) => {
  const sizes = [page.viewportSize(), ...(extraWidths[info.project.name] ?? [])].filter((s) => s !== null);
  for (const textSize of ["small", "medium", "large", "larger"]) {
    for (const size of sizes) {
      await page.setViewportSize(size);
      await page.goto("/debug");
      await page.evaluate((s) => localStorage.setItem("meatspace.textSize", s), textSize);
      const root = await openComponents(page);
      const at = `${textSize} at ${size.width}px`;
      expect(await pageFits(page), at).toBe(true);
      const wrap = section(root, "Table").locator(".ms-table");
      const [w, t] = await Promise.all([wrap.boundingBox(), wrap.locator("table").boundingBox()]);
      expect((t?.width ?? 0) - (w?.width ?? 0), at).toBeLessThanOrEqual(0.5);
      // Each label fits inside its segment's padding.
      for (const segment of await root.locator(".ms-seg > label").all())
        expect(await fitsInPadding(segment), `${await segment.textContent()}, ${at}`).toBe(true);

      await root.getByRole("button", { name: "Open form dialog" }).click();
      const dialog = page.getByRole("dialog", { name: "Space settings" });
      expect(await fits(dialog.locator(".ms-dialog-body")), at).toBe(true);
      // Options side by side are as tall as each other: none wraps its text beside one that doesn't.
      const rows = await dialog.locator(".ms-radio-opt").evaluateAll((os) => {
        const byTop = new Map<number, Set<number>>();
        for (const o of os) {
          const r = o.getBoundingClientRect();
          const top = Math.round(r.top);
          byTop.set(top, (byTop.get(top) ?? new Set()).add(Math.round(r.height)));
        }
        return [...byTop.values()].map((hs) => hs.size);
      });
      for (const heights of rows) expect(heights, at).toBe(1);
      await page.keyboard.press("Escape");
    }
  }
});
