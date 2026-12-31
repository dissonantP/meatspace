import { expect, type Page, test } from "@playwright/test";

// QA for tasks 135 (text size and font), 136 (the preset color schemes) and 137 (custom schemes), in
// Admin › Appearance. The builder's flows are in appearance.e2e.ts; these cover what they don't.

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const panel = (page: Page, name: string) => page.getByRole("region", { name });
const schemes = (page: Page) => page.getByRole("radiogroup", { name: "Color scheme" });
const editor = (page: Page) => page.getByRole("dialog", { name: /^(New|Edit) scheme$/ });
const allColors = (page: Page) => editor(page).getByText("All colors").click();
const rootSize = (page: Page) => page.evaluate(() => getComputedStyle(document.documentElement).fontSize);
/** A token or property as `.ms` (the App's root) computes it. */
const appStyle = (page: Page, prop: string) =>
  page
    .locator(".ms")
    .first()
    .evaluate((el, p) => getComputedStyle(el).getPropertyValue(p).trim(), prop);

async function openAppSettings(page: Page) {
  await page.goto("/admin/appearance");
  await expect(page.locator("#ms-admin-title")).toHaveText("Appearance");
}

/** The page doesn't scroll sideways, and nothing in the settings sticks out of the window. */
async function expectNoOverflow(page: Page) {
  const { scroll, wide } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth - window.innerWidth,
    wide: [...document.querySelectorAll(".ms *")]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        return (
          r.width > 0 && r.height > 0 && r.right > window.innerWidth + 1 && getComputedStyle(e).position !== "fixed"
        );
      })
      .map((e) => `${e.tagName}.${e.className}`),
  }));
  expect(scroll).toBeLessThanOrEqual(0);
  expect(wide).toEqual([]);
}

const EMBER = {
  bg: "#0d0e10",
  panel: "#15171a",
  raised: "#1d2024",
  sunk: "#0a0b0c",
  fg: "#e8e8e8",
  border: "#2b2f35",
  accent: "#f0803c",
};
const SWISS = { bg: "#0a0a0a", accent: "#c9c7bd" };
const PAPER = { bg: "#f7f6f3", panel: "#efede8", raised: "#ffffff", fg: "#1c1b19", accent: "#b4521a" };
const rgb = (hex: string) => `rgb(${[1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)).join(", ")})`;

/**
 * Every visible element inside the App (its root and anything portaled, like menus and dialogs) whose
 * colors include one of `colors`: what a scheme switch didn't reach. Swatches are left out.
 */
async function elementsColored(page: Page, colors: string[]) {
  return page.evaluate((wanted) => {
    const props = ["color", "background-color", "border-top-color", "border-bottom-color", "outline-color"];
    const hits: string[] = [];
    for (const e of document.querySelectorAll(".ms, .ms *")) {
      // A scheme's swatch shows that scheme's own colors.
      if (e.closest(".ms-swatch")) continue;
      const r = e.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const s = getComputedStyle(e);
      if (s.visibility === "hidden") continue;
      for (const p of props) {
        const v = s.getPropertyValue(p);
        if (p.startsWith("border") && s.getPropertyValue(p.replace("color", "width")) === "0px") continue;
        if (p === "outline-color" && s.outlineStyle === "none") continue;
        if (wanted.includes(v)) hits.push(`${e.tagName}.${e.className} ${p}=${v}`);
      }
    }
    return hits;
  }, colors);
}
const emberColors = Object.values(EMBER).map(rgb);

async function makeSpace(page: Page, name: string) {
  const res = await page.request.post("/api/spaces", { data: { name } });
  expect(res.ok()).toBe(true);
}

async function showNavigator(page: Page) {
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
}

// 135: text size.

test("A+ twice is the same size as Ctrl + twice, it grows the App's text, and the size is kept after a reload", async ({
  page,
}) => {
  await openAppSettings(page);
  const size = panel(page, "Text");
  const title = page.locator("#ms-admin-title");
  const before = await title.evaluate((e) => Number.parseFloat(getComputedStyle(e).fontSize));
  await expect(size.getByRole("button", { name: /^Reset/ })).toBeDisabled();
  await size.getByRole("button", { name: "Larger text" }).click();
  await expect(size.getByLabel("Text size")).toHaveText("111%");
  await size.getByRole("button", { name: "Larger text" }).click();
  await expect(size.getByLabel("Text size")).toHaveText("122%");
  const byButton = await rootSize(page);
  const after = await title.evaluate((e) => Number.parseFloat(getComputedStyle(e).fontSize));
  expect(after).toBeGreaterThan(before);
  await expectNoOverflow(page);

  // The size is kept, and it shows after a reload.
  await page.reload();
  await expect(size.getByLabel("Text size")).toHaveText("122%");
  expect(await rootSize(page)).toBe(byButton);

  // Reset, then Ctrl + twice lands where A+ twice did, and the panel follows the keys.
  await size.getByRole("button", { name: /^Reset/ }).click();
  await expect(size.getByLabel("Text size")).toHaveText("100%");
  await expect(size.getByRole("button", { name: /^Reset/ })).toBeDisabled();
  await page.keyboard.press("Control+Equal");
  await page.keyboard.press("Control+Equal");
  await expect(size.getByLabel("Text size")).toHaveText("122%");
  expect(await rootSize(page)).toBe(byButton);
  await page.keyboard.press("Control+0");
  await expect(size.getByLabel("Text size")).toHaveText("100%");

  // A− down to the smallest size, where it stops.
  await size.getByRole("button", { name: "Smaller text" }).click();
  await expect(size.getByLabel("Text size")).toHaveText("89%");
  await size.getByRole("button", { name: "Smaller text" }).click();
  await size.getByRole("button", { name: "Smaller text" }).click();
  await expect(size.getByLabel("Text size")).toHaveText("67%");
  await expect(size.getByRole("button", { name: "Smaller text" })).toBeDisabled();
  await size.getByRole("button", { name: /^Reset/ }).click();
  await page.reload();
  await expect(size.getByLabel("Text size")).toHaveText("100%");
  expect(await rootSize(page)).toBe("18px");
});

// 135: fonts.

test("a text and code font picked here apply across the App, load, and are kept after a reload", async ({ page }) => {
  await openAppSettings(page);
  const font = panel(page, "Text");
  await font.getByRole("combobox", { name: "Font", exact: true }).click();
  await page.getByRole("option", { name: "Atkinson Hyperlegible" }).click();
  await font.getByRole("combobox", { name: "Code font" }).click();
  await page.getByRole("option", { name: "IBM Plex Mono" }).click();
  await expect(font.getByRole("combobox", { name: "Font", exact: true })).toHaveText("Atkinson Hyperlegible");
  await expect(font.getByRole("combobox", { name: "Code font" })).toHaveText("IBM Plex Mono");
  // The settings' own text is in it at once, and the font's files load.
  await expect
    .poll(() => page.locator("#ms-admin-title").evaluate((e) => getComputedStyle(e).fontFamily))
    .toMatch(/^"Atkinson Hyperlegible Next Variable"/);
  await expect
    .poll(() =>
      page.evaluate(() =>
        document.fonts.ready.then(() => document.fonts.check('16px "Atkinson Hyperlegible Next Variable"')),
      ),
    )
    .toBe(true);
  await expectNoOverflow(page);

  // Elsewhere in the App after a reload: the navigator in the text font, an instructions editor in the code font.
  await page.reload();
  await expect(font.getByRole("combobox", { name: "Font", exact: true })).toHaveText("Atkinson Hyperlegible");
  await expect(font.getByRole("combobox", { name: "Code font" })).toHaveText("IBM Plex Mono");
  await page.goto("/admin/instructions");
  const mono = page.locator("textarea.ms-mono").first();
  await expect(mono).toBeVisible();
  expect(await mono.evaluate((e) => getComputedStyle(e).fontFamily)).toMatch(/^"IBM Plex Mono"/);
  await expect
    .poll(() => page.evaluate(() => document.fonts.ready.then(() => document.fonts.check('16px "IBM Plex Mono"'))))
    .toBe(true);
  await page.goto("/");
  await showNavigator(page);
  const nav = page.getByRole("complementary", { name: "Navigator" });
  expect(await nav.evaluate((e) => getComputedStyle(e).fontFamily)).toMatch(/^"Atkinson Hyperlegible Next Variable"/);

  // Back to the defaults.
  await openAppSettings(page);
  await font.getByRole("combobox", { name: "Font", exact: true }).click();
  await page.getByRole("option", { name: "Inter" }).click();
  await font.getByRole("combobox", { name: "Code font" }).click();
  await page.getByRole("option", { name: "JetBrains Mono" }).click();
  await expect.poll(() => appStyle(page, "--mono")).toMatch(/^"JetBrains Mono Variable"/);
  expect(await appStyle(page, "font-family")).toMatch(/^"Inter Variable"/);
});

test("the look is kept per device: a fresh browser has the defaults", async ({ page, browser }) => {
  await openAppSettings(page);
  await schemes(page).getByText("Moss").click();
  await expect.poll(() => appStyle(page, "--accent")).toBe("#9ccc65");
  const other = await browser.newContext({ storageState: "e2e/.auth.json" });
  const fresh = await other.newPage();
  await fresh.goto("/admin/appearance");
  await expect(schemes(fresh).getByRole("radio", { name: "Swiss" })).toBeChecked();
  expect(await appStyle(fresh, "--accent")).toBe(SWISS.accent);
  await other.close();
});

// 136: the presets.

test("the five presets, each with its swatch, pick like radios and each restyles the App", async ({ page }, info) => {
  await openAppSettings(page);
  const group = schemes(page);
  await expect(group.getByRole("radio")).toHaveCount(5);
  await expect(group.locator(".ms-scheme-name")).toHaveText(["Swiss", "Ember", "Graphite", "Moss", "Paper"]);
  await expect(group.locator(".ms-swatch")).toHaveCount(5);
  // Each swatch shows its own scheme: Paper's is light, Swiss's and Ember's dark.
  const swatchBg = (i: number) =>
    group
      .locator(".ms-swatch-bar i")
      .nth(i * 4)
      .evaluate((e) => getComputedStyle(e).backgroundColor);
  expect(await swatchBg(0)).toBe(rgb(SWISS.bg));
  expect(await swatchBg(1)).toBe(rgb(EMBER.bg));
  expect(await swatchBg(4)).toBe(rgb(PAPER.bg));
  await page.screenshot({ path: info.outputPath("schemes.png"), fullPage: true });

  const accents = { Graphite: "#5aa2ff", Moss: "#9ccc65", Paper: PAPER.accent, Ember: EMBER.accent };
  for (const [name, accent] of Object.entries(accents)) {
    await group.getByText(name, { exact: true }).click();
    await expect(group.getByRole("radio", { name })).toBeChecked();
    await expect(group.getByRole("radio", { checked: true })).toHaveCount(1);
    await expect.poll(() => appStyle(page, "--accent")).toBe(accent);
  }
  // Arrow keys move the pick, like any radio group.
  await group.getByRole("radio", { name: "Ember" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(group.getByRole("radio", { name: "Graphite" })).toBeChecked();
  await expect.poll(() => appStyle(page, "--accent")).toBe("#5aa2ff");
  await group.getByText("Ember", { exact: true }).click();
});

test("under Paper a ⋯ menu, a dialog and the App's pages leave no Ember color behind, and a reload keeps it", async ({
  page,
}, info) => {
  const name = unique("Paper space");
  await makeSpace(page, name);
  await openAppSettings(page);
  await schemes(page).getByText("Paper", { exact: true }).click();
  await expect.poll(() => appStyle(page, "--bg")).toBe(PAPER.bg);
  await page.screenshot({ path: info.outputPath("paper-settings.png"), fullPage: true });
  expect(await elementsColored(page, emberColors)).toEqual([]);

  await page.reload();
  await expect(schemes(page).getByRole("radio", { name: "Paper" })).toBeChecked();
  expect(await appStyle(page, "--bg")).toBe(PAPER.bg);

  // The ⋯ menu on a navigator row.
  await page.goto("/");
  await showNavigator(page);
  const nav = page.getByRole("complementary", { name: "Navigator" });
  const row = nav.locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  const menu = page.getByRole("menu", { name: "More" });
  await expect(menu).toBeVisible();
  const menuBg = await menu.evaluate((e) => getComputedStyle(e).backgroundColor);
  expect([rgb(PAPER.raised), rgb(PAPER.panel), rgb(PAPER.bg)]).toContain(menuBg);
  expect(
    await menu
      .getByRole("menuitem")
      .first()
      .evaluate((e) => getComputedStyle(e).color),
  ).toBe(rgb(PAPER.fg));
  await page.screenshot({ path: info.outputPath("paper-menu.png") });
  expect(await elementsColored(page, emberColors)).toEqual([]);

  // A dialog opened from the menu.
  await menu.getByRole("menuitem", { name: "New subspace" }).click();
  const dialog = page.getByRole("dialog", { name: "New space" });
  await expect(dialog).toBeVisible();
  // Polled: the dialog's first render can be replaced, leaving a node with no style.
  const paper = [rgb(PAPER.raised), rgb(PAPER.panel), rgb(PAPER.bg)];
  await expect
    .poll(async () => paper.includes(await dialog.evaluate((e) => getComputedStyle(e).backgroundColor)))
    .toBe(true);
  await page.screenshot({ path: info.outputPath("paper-dialog.png") });
  expect(await elementsColored(page, emberColors)).toEqual([]);
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();

  // The open space itself.
  await nav.getByRole("button", { name, exact: true }).click();
  await expect(page.getByRole("region", { name, exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("paper-space.png") });
  expect(await elementsColored(page, emberColors)).toEqual([]);

  await openAppSettings(page);
  await schemes(page).getByText("Ember", { exact: true }).click();
  await expect.poll(() => appStyle(page, "--bg")).toBe(EMBER.bg);
});

// 137: custom schemes.

test("Custom scheme copies the scheme in use, lists every token with a picker and hex, and sits beside the presets", async ({
  page,
}, info) => {
  await openAppSettings(page);
  await schemes(page).getByText("Moss", { exact: true }).click();
  await page.getByRole("button", { name: "Custom scheme" }).click();
  const dialog = editor(page);
  await expect(dialog.getByLabel("Name")).toHaveValue("Moss copy");
  // Every color token the App's stylesheet has, each with a picker and a hex holding Moss's value.
  const tokens = await page.evaluate(() => {
    const names = new Set<string>();
    for (const sheet of document.styleSheets)
      for (const rule of sheet.cssRules)
        if (rule instanceof CSSStyleRule && rule.selectorText === ".ms")
          for (const p of rule.style) if (p.startsWith("--")) names.add(p);
    const root = getComputedStyle(document.querySelector(".ms") as Element);
    return [...names].filter((n) => /^#[0-9a-f]{6,8}$/i.test(root.getPropertyValue(n).trim()));
  });
  expect(tokens.length).toBeGreaterThan(20);
  await expect(dialog.locator("input[type=color]")).toHaveCount(tokens.length);
  await expect(dialog.locator(".ms-token-hex")).toHaveCount(tokens.length);
  const hexes = await dialog.locator(".ms-token-hex").evaluateAll((es) => es.map((e) => (e as HTMLInputElement).value));
  const live = await page.evaluate(
    (ts) =>
      ts.map((t) =>
        getComputedStyle(document.querySelector(".ms") as Element)
          .getPropertyValue(t)
          .trim(),
      ),
    tokens,
  );
  expect([...hexes].sort()).toEqual([...live].sort());
  await allColors(page);
  await expect(dialog.getByLabel("Accent hex", { exact: true })).toHaveValue("#9ccc65");
  await page.screenshot({ path: info.outputPath("editor.png"), fullPage: true });
  await expectNoOverflow(page);

  // The picker changes the color live, and the hex follows.
  await dialog.getByLabel("Accent", { exact: true }).fill("#ff00aa");
  await expect.poll(() => appStyle(page, "--accent")).toBe("#ff00aa");
  await expect(dialog.getByLabel("Accent hex", { exact: true })).toHaveValue("#ff00aa");
  // An 8-digit hex with opacity, typed in capitals, is taken.
  await dialog.getByLabel("Accent wash hex", { exact: true }).fill("#FF00AA22");
  await expect.poll(() => appStyle(page, "--accent-wash")).toBe("#ff00aa22");
  // A half-typed hex is marked and changes nothing; leaving the field shows the color again.
  await dialog.getByLabel("Text hex", { exact: true }).fill("#12");
  await expect(dialog.getByLabel("Text hex", { exact: true })).toHaveAttribute("aria-invalid", "true");
  expect(await appStyle(page, "--fg")).toBe("#e4e8e1");
  await dialog.getByLabel("Name").focus();
  await expect(dialog.getByLabel("Text hex", { exact: true })).toHaveValue("#e4e8e1");
  // An empty name is marked and doesn't rename it.
  await dialog.getByLabel("Name").fill("");
  await expect(dialog.getByLabel("Name")).toHaveAttribute("aria-invalid", "true");
  const name = unique("Mine");
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();

  // Beside the presets, picked, with an edit button; the presets have none.
  const group = schemes(page);
  await expect(group.locator(".ms-scheme-name")).toHaveText(["Swiss", "Ember", "Graphite", "Moss", "Paper", name]);
  await expect(group.getByRole("radio", { name })).toBeChecked();
  await expect(page.getByRole("button", { name: /^Edit / })).toHaveCount(1);
  await page.reload();
  await expect(group.getByRole("radio", { name })).toBeChecked();
  expect(await appStyle(page, "--accent")).toBe("#ff00aa");
  expect(await appStyle(page, "--accent-wash")).toBe("#ff00aa22");

  // Picking a preset and back again.
  await group.getByText("Paper", { exact: true }).click();
  await expect.poll(() => appStyle(page, "--accent")).toBe(PAPER.accent);
  await group.getByText(name, { exact: true }).click();
  await expect.poll(() => appStyle(page, "--accent")).toBe("#ff00aa");

  // Cleanup: delete it; the App goes back to Swiss.
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  await editor(page).getByRole("button", { name: "Delete" }).click();
  await page
    .getByRole("dialog", { name: `Delete ${name}?` })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(group.getByRole("radio")).toHaveCount(5);
  await expect(group.getByRole("radio", { name: "Swiss" })).toBeChecked();
});

test("a duplicate carries the edits and is its own scheme; deleting the copy keeps the original, and a reload keeps it", async ({
  page,
}) => {
  await openAppSettings(page);
  await page.getByRole("button", { name: "Custom scheme" }).click();
  const dialog = editor(page);
  const name = unique("Base");
  const group = schemes(page);
  await dialog.getByLabel("Name").fill(name);
  await allColors(page);
  await dialog.getByLabel("Accent hex", { exact: true }).fill("#123456");
  await expect.poll(() => appStyle(page, "--accent")).toBe("#123456");
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  await dialog.getByRole("button", { name: "Duplicate" }).click();
  await expect(dialog.getByLabel("Name")).toHaveValue(`${name} copy`);
  await allColors(page);
  await expect(dialog.getByLabel("Accent hex", { exact: true })).toHaveValue("#123456");
  // The copy is its own scheme: changing it leaves the original alone.
  await dialog.getByLabel("Accent hex", { exact: true }).fill("#654321");
  await expect.poll(() => appStyle(page, "--accent")).toBe("#654321");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(group.getByRole("radio", { name: `${name} copy` })).toBeChecked();
  await group.getByText(name, { exact: true }).click();
  await expect.poll(() => appStyle(page, "--accent")).toBe("#123456");

  // Editing shows the edited one without picking it, and Discard goes back.
  await page.getByRole("button", { name: `Edit ${name} copy` }).click();
  await expect(dialog.getByLabel("Name")).toHaveValue(`${name} copy`);
  await expect.poll(() => appStyle(page, "--accent")).toBe("#654321");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect.poll(() => appStyle(page, "--accent")).toBe("#123456");
  await group.getByText(`${name} copy`, { exact: true }).click();
  await page.getByRole("button", { name: `Edit ${name} copy` }).click();
  // Its delete can be cancelled.
  await editor(page).getByRole("button", { name: "Delete" }).click();
  const confirm = page.getByRole("dialog", { name: `Delete ${name} copy?` });
  await confirm.getByRole("button", { name: "Cancel" }).click();
  await expect(confirm).toBeHidden();
  await expect(editor(page)).toBeVisible();
  await editor(page).getByRole("button", { name: "Delete" }).click();
  await confirm.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  // The copy was in use, so Swiss takes its place; the original is untouched.
  await expect(group.locator(".ms-scheme-name")).toHaveText(["Swiss", "Ember", "Graphite", "Moss", "Paper", name]);
  await expect(group.getByRole("radio", { name: "Swiss" })).toBeChecked();
  await group.getByText(name, { exact: true }).click();
  await page.reload();
  await expect(group.locator(".ms-scheme-name")).toHaveText(["Swiss", "Ember", "Graphite", "Moss", "Paper", name]);
  await expect(group.getByRole("radio", { name, exact: true })).toBeChecked();
  expect(await appStyle(page, "--accent")).toBe("#123456");

  // Cleanup.
  await page.getByRole("button", { name: `Edit ${name}` }).click();
  await editor(page).getByRole("button", { name: "Delete" }).click();
  await page
    .getByRole("dialog", { name: `Delete ${name}?` })
    .getByRole("button", { name: "Delete" })
    .click();
  await expect(group.getByRole("radio")).toHaveCount(5);
});

test("a custom scheme made from Paper is light, browser controls included", async ({ page }) => {
  await openAppSettings(page);
  await schemes(page).getByText("Paper", { exact: true }).click();
  await page.getByRole("button", { name: "Custom scheme" }).click();
  const dialog = editor(page);
  await expect(dialog.getByLabel("Name")).toHaveValue("Paper copy");
  expect(await appStyle(page, "color-scheme")).toBe("light");
  // Turning its background dark makes it a dark scheme.
  await allColors(page);
  await dialog.getByLabel("App hex", { exact: true }).fill("#101010");
  await expect.poll(() => appStyle(page, "color-scheme")).toBe("dark");
  await dialog.getByRole("button", { name: "Discard" }).click();
  await expect.poll(() => appStyle(page, "color-scheme")).toBe("light");
  await expect(schemes(page).getByRole("radio")).toHaveCount(5);
});
