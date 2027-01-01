import { expect, type Locator, type Page, test } from "@playwright/test";

const states = [
  { state: "working", word: "working", color: "--st-working", square: false, pulse: true },
  { state: "idle", word: "idle", color: "--st-idle", square: false, pulse: false },
  { state: "blocked", word: "blocked", color: "--st-blocked", square: true, pulse: false },
  { state: "crashed", word: "crashed", color: "--st-blocked", square: true, pulse: false },
  { state: "restarting", word: "restarting", color: "--st-working", square: false, pulse: true },
  { state: "new", word: "new updates", color: "--st-new", square: false, pulse: false },
];

async function openComponents(page: Page) {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  const root = page.locator(".ms.cp");
  await expect(root).toBeVisible();
  return root;
}

const section = (root: Locator, title: string) =>
  root.locator(".cp-section", { has: root.page().getByRole("heading", { name: title, exact: true }) });

/** A token resolved to px or rgb, by styling a probe with it. */
const resolve = (root: Locator, prop: "width" | "color", name: string) =>
  root.evaluate(
    (el, [p, n]) => {
      const probe = el.appendChild(document.createElement("i"));
      probe.style.setProperty(p, `var(${n})`);
      probe.style.display = "block";
      const s = getComputedStyle(probe);
      const v = p === "width" ? probe.getBoundingClientRect().width : s.color;
      probe.remove();
      return v;
    },
    [prop, name] as const,
  );

const mark = (el: Locator) =>
  el.evaluate((e) => {
    const s = getComputedStyle(e, "::before");
    const r = e.getBoundingClientRect();
    return {
      // Working is a ring: its color is the bright arc, the disc is the background.
      color: s.animationName === "ms-spin" ? s.borderTopColor : s.backgroundColor,
      radius: s.borderTopLeftRadius,
      width: Number.parseFloat(s.width),
      height: Number.parseFloat(s.height),
      animation: s.animationName,
      visible: r.width > 0 && r.height > 0,
    };
  });

test("each state shows its color and shape, as a dot alone and with its word", async ({ page }, info) => {
  const root = await openComponents(page);
  const box = section(root, "States");
  for (const s of states) {
    const color = await resolve(root, "color", s.color);
    const dot = box.getByRole("img", { name: s.word, exact: true });
    await expect(dot).toHaveCount(1);
    await expect(dot).toHaveAttribute("title", s.word);
    await expect(dot).toHaveText("");
    const word = box.locator(`.ms-st[data-state="${s.state}"]:not([role])`);
    await expect(word).toHaveText(s.word);
    for (const el of [dot, word]) {
      const m = await mark(el);
      expect(m.visible, s.state).toBe(true);
      expect(m.color, s.state).toBe(color);
      expect(m.width, s.state).toBeGreaterThan(0);
      expect(m.width, s.state).toBe(m.height);
      if (s.square) expect(m.radius, s.state).toBe("0px");
      else expect(m.radius, s.state).toBe("50%");
      expect(m.animation !== "none", `${s.state} pulses`).toBe(s.pulse);
    }
    // The word is in the state's color too.
    expect(await word.evaluate((e) => getComputedStyle(e).color)).toBe(color);
  }
  // Blocked differs from working and idle by shape, not only color.
  expect((await mark(box.getByRole("img", { name: "blocked" }))).radius).not.toBe(
    (await mark(box.getByRole("img", { name: "idle" }))).radius,
  );
  await box.screenshot({ path: info.outputPath("states.png") });
});

test("states don't pulse when the user asks for reduced motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const root = await openComponents(page);
  for (const name of ["working", "restarting"]) {
    expect((await mark(section(root, "States").getByRole("img", { name }))).animation).toBe("none");
  }
});

test("every icon is an --icon glyph in a --row-h square slot", async ({ page }, info) => {
  const root = await openComponents(page);
  const icon = await resolve(root, "width", "--icon");
  const rowH = await resolve(root, "width", "--row-h");
  expect(icon).toBeGreaterThan(0);
  expect(rowH).toBeGreaterThan(icon);
  const box = section(root, "Icons");
  const names = await box.locator(".cp-icon code").allTextContents();
  expect(names.length).toBeGreaterThan(50);
  for (const name of ["back", "x", "settings", "trash", "plus", "send", "search", "more", "right", "down"]) {
    expect(names).toContain(name);
  }
  const sizes = await box.locator(".ms-icon").evaluateAll((slots) =>
    slots.map((slot) => {
      const svg = slot.querySelector("svg") as SVGSVGElement;
      const s = slot.getBoundingClientRect();
      const g = svg.getBoundingClientRect();
      return {
        slot: [s.width, s.height],
        glyph: [g.width, g.height],
        centered:
          Math.abs(s.left + s.width / 2 - (g.left + g.width / 2)) < 0.6 &&
          Math.abs(s.top + s.height / 2 - (g.top + g.height / 2)) < 0.6,
        drawn: svg.querySelectorAll("path, circle, rect, line, polyline, polygon").length > 0,
        hidden: svg.getAttribute("aria-hidden"),
        stroke: getComputedStyle(svg).stroke,
      };
    }),
  );
  expect(sizes.length).toBe(names.length);
  sizes.forEach((s, i) => {
    expect(s.slot[0], names[i]).toBeCloseTo(rowH, 1);
    expect(s.slot[1], names[i]).toBeCloseTo(rowH, 1);
    expect(s.glyph[0], names[i]).toBeCloseTo(icon, 1);
    expect(s.glyph[1], names[i]).toBeCloseTo(icon, 1);
    expect(s.centered, names[i]).toBe(true);
    expect(s.drawn, names[i]).toBe(true);
    expect(s.hidden, names[i]).toBe("true");
    expect(s.stroke, names[i]).not.toBe("none");
  });
  // State dots sit in the same slot.
  for (const slot of await section(root, "States").locator(".ms-icon").all()) {
    const r = await slot.boundingBox();
    expect(r?.width).toBeCloseTo(rowH, 1);
    expect(r?.height).toBeCloseTo(rowH, 1);
  }
  await box.screenshot({ path: info.outputPath("icons.png") });
});

test("icon buttons show a tooltip and have a screen reader name", async ({ page }) => {
  const root = await openComponents(page);
  const rowH = await resolve(root, "width", "--row-h");
  const icon = await resolve(root, "width", "--icon");
  const buttons = section(root, "Buttons").locator("button.icon");
  await expect(buttons).toHaveCount(8);
  for (const b of await buttons.all()) {
    const label = await b.getAttribute("aria-label");
    expect(label).toMatch(/^New space \(\w+\)$/);
    await expect(b).toHaveAttribute("title", label as string);
    await expect(b).toHaveAccessibleName(label as string);
    await expect(b).toHaveText("");
    const r = await b.boundingBox();
    expect(r?.width).toBeCloseTo(rowH, 1);
    expect(r?.height).toBeCloseTo(rowH, 1);
    expect((await b.locator("svg").boundingBox())?.width).toBeCloseTo(icon, 1);
  }
  // The accessibility tree names each one, and the glyph adds nothing to it.
  await expect(root.getByRole("button", { name: "New space (primary)" })).toHaveCount(2);
  await expect(root.getByRole("button", { name: "New space (primary)" }).first()).toBeEnabled();
  await expect(root.getByRole("button", { name: "New space (primary)" }).first()).toMatchAriaSnapshot(
    `- button "New space (primary)"`,
  );
  // Hovering shows the tooltip (a native one: the browser draws it from the title of what's hovered).
  const enabled = root.getByRole("button", { name: "New space (danger)" }).first();
  await enabled.hover();
  expect(await page.evaluate(() => (document.querySelector("button.icon:hover") as HTMLElement | null)?.title)).toBe(
    "New space (danger)",
  );
  // Disabled ones keep their name.
  await expect(root.getByRole("button", { name: "New space (default)" }).nth(1)).toBeDisabled();
});

test("the count pill is filled and fits its count", async ({ page }, info) => {
  const root = await openComponents(page);
  const box = section(root, "Count");
  const pills = box.locator(".ms-count");
  await expect(pills).toHaveText(["3", "12", "128", "3"]);
  const accent = await resolve(root, "color", "--accent");
  const accentFg = await resolve(root, "color", "--accent-fg");
  for (const p of await pills.all()) {
    const s = await p.evaluate((e) => ({
      bg: getComputedStyle(e).backgroundColor,
      fg: getComputedStyle(e).color,
      fits: e.scrollWidth <= e.clientWidth,
    }));
    expect(s.bg).toBe(accent);
    expect(s.fg).toBe(accentFg);
    expect(s.fits).toBe(true);
  }
  // In a button, the pill sits inside it and the button names its count.
  const button = box.getByRole("button", { name: "What's new 3" });
  await expect(button).toBeVisible();
  const [b, p] = [await button.boundingBox(), await button.locator(".ms-count").boundingBox()];
  if (!b || !p) throw new Error("no box");
  expect(p.y).toBeGreaterThanOrEqual(b.y);
  expect(p.y + p.height).toBeLessThanOrEqual(b.y + b.height);
  expect(p.x + p.width).toBeLessThanOrEqual(b.x + b.width);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await box.screenshot({ path: info.outputPath("count.png") });
  await page.screenshot({ path: info.outputPath("page.png"), fullPage: true });
});
