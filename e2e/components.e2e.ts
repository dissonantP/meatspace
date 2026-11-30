import { expect, type Page, test } from "@playwright/test";

// Every color in the wireframe's :root, each of which must be a token.
const wireframeColors = [
  "--bg",
  "--panel",
  "--raised",
  "--sunk",
  "--border",
  "--border-strong",
  "--hair",
  "--fg",
  "--muted",
  "--accent",
  "--accent-fg",
  "--accent-wash",
  "--accent-line",
  "--user",
  "--user-line",
  "--danger",
  "--ok",
  "--link",
  "--tree",
  "--overlay",
  "--shadow",
  "--danger-wash",
  "--danger-line",
  "--st-working",
  "--st-idle",
  "--st-blocked",
  "--st-new",
];

async function openComponents(page: Page) {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  return page.locator(".ms.cp");
}

const token = (page: Page, name: string) =>
  page.locator(".ms.cp").evaluate((el, n) => getComputedStyle(el).getPropertyValue(n).trim(), name);

test("Components shows every token, the type scale and the sizes", async ({ page }, info) => {
  const root = await openComponents(page);
  const swatches = await root.locator(".cp-swatch code").allTextContents();
  for (const name of wireframeColors) expect(swatches).toContain(name);
  expect(await token(page, "--st-working")).not.toBe(await token(page, "--accent"));

  const type = await root.locator(".cp-type code").allTextContents();
  expect(type).toEqual(expect.arrayContaining(["--fs-s", "--fs", "--fs-l"]));
  const sizes = await root.locator(".cp-size code").allTextContents();
  expect(sizes).toEqual(expect.arrayContaining(["--control-h", "--row-h", "--icon", "--radius", "--bw"]));

  // Rows scale with the text size (the root font size), and are larger on phones.
  const [rowH, rem] = await root.evaluate((el) => {
    const probe = el.appendChild(document.createElement("div"));
    probe.style.height = "var(--row-h)";
    const h = probe.getBoundingClientRect().height;
    probe.remove();
    return [h, Number.parseFloat(getComputedStyle(document.documentElement).fontSize)];
  });
  expect(rowH).toBeCloseTo(info.project.name === "phone" ? 2.25 * 1.0625 * rem : 1.75 * rem);
  // The page reports each size as measured.
  await expect(root.locator(".cp-size", { hasText: "--row-h" })).toContainText(`${Math.round(rowH * 100) / 100}px`);
  // Each token's name is readable in full.
  for (const code of await root.locator(".cp-swatch code").all()) {
    expect(await code.evaluate((c) => c.scrollWidth <= c.clientWidth), `${await code.textContent()}`).toBe(true);
  }

  expect(await root.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/^"?Archivo/);
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => document.fonts.check(`16px "Archivo Variable"`))).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("components.png"), fullPage: true });
});

test("Components shows each button and input variant", async ({ page }) => {
  const root = await openComponents(page);
  for (const name of ["Default", "Primary", "Danger", "Ghost"]) {
    await expect(root.getByRole("button", { name, exact: true })).toHaveCount(2);
  }
  const buttons = root.locator("section", { has: page.getByRole("heading", { name: "Buttons", exact: true }) });
  await expect(buttons.locator("button.icon")).toHaveCount(8);
  await expect(buttons.locator("button:disabled")).toHaveCount(8);
  // Danger is an outlined button in the danger color.
  const danger = root.getByRole("button", { name: "Danger", exact: true }).first();
  expect(await danger.evaluate((b) => getComputedStyle(b).color)).toBe(
    await root.evaluate((el) => {
      const probe = el.appendChild(document.createElement("i"));
      probe.style.color = "var(--danger)";
      const c = getComputedStyle(probe).color;
      probe.remove();
      return c;
    }),
  );
  await expect(root.getByRole("combobox", { name: "Select" })).toBeVisible();
  for (const label of ["Text", "Placeholder", "Invalid", "Disabled", "Text area (mono)"]) {
    await expect(root.getByLabel(label, { exact: true })).toBeVisible();
  }
  await expect(root.getByRole("checkbox")).toBeVisible();
  await expect(root.locator(".cp-fields").getByRole("radio")).toHaveCount(4);
  await expect(root.getByRole("switch")).toHaveCount(2);
});

test("tabbing through Components shows a focus ring on every control", async ({ page }, info) => {
  const root = await openComponents(page);
  // A segmented control is one stop (its checked radio); table rows that open are stops too. Menu items
  // aren't stops; the arrow keys move between them.
  const controls = root.locator(
    ':is(button:enabled, input:enabled:not(.ms-seg input), .ms-seg input:checked, select, textarea):not([tabindex="-1"]), tr[tabindex]',
  );
  await page.getByRole("button", { name: "Components", exact: true }).focus();
  // The four radios are one tab stop.
  // Controls in a closed popover (the Options switches) aren't stops either.
  const stops = (await controls.count()) - 3 - (await root.locator(".ms-popover input").count());
  for (let i = 0; i < stops; i++) {
    await page.keyboard.press("Tab");
    const focus = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement;
      // A row's open button draws its ring on the ::after that covers the row; a segment's on its label.
      const ringed = el.matches(".ms-seg input") ? (el.parentElement as HTMLElement) : el;
      const s = getComputedStyle(ringed, el.matches(".ms-row-open") ? "::after" : null);
      // A text field's focus is its border going to the text color (the danger color when invalid), not an outline.
      const field = el.matches("input:not([type=checkbox], [type=radio]), select, textarea, .ms-select");
      const text = getComputedStyle(el.closest(".ms") ?? document.body).color;
      const fieldRing = field && (s.borderTopColor === text || el.getAttribute("aria-invalid") === "true");
      return {
        inside: !!el.closest(".ms.cp"),
        visible: el.matches(":focus-visible"),
        ring: s.outlineStyle !== "none" || s.boxShadow !== "none" || fieldRing,
        what: el.outerHTML.slice(0, 80),
      };
    });
    // Focus left the page's last stop: every control was tabbed through.
    if (focus.what.startsWith("<body")) break;
    expect(focus.inside, focus.what).toBe(true);
    expect(focus.visible, focus.what).toBe(true);
    expect(focus.ring, focus.what).toBe(true);
    if (i === 1) await page.screenshot({ path: info.outputPath("focus.png") });
  }
});
