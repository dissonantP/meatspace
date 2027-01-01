import { expect, type Page, test } from "@playwright/test";

async function openRows(page: Page) {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  const box = page.locator(".cp-section", { has: page.getByRole("heading", { name: "Rows", exact: true }) });
  await expect(box).toBeVisible();
  return box;
}

const opacity = (page: Page, row: string) =>
  page
    .locator(".ms-row", { hasText: row })
    .getByRole("button", { name: "More" })
    .evaluate((e) => getComputedStyle(e).opacity);

test("rows are one height, icons first, and long names truncate without pushing icons", async ({ page }, info) => {
  const box = await openRows(page);
  const rows = box.locator(".ms-row");
  const heights = await rows.evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  expect(new Set(heights).size).toBe(1);
  const long = rows.filter({ hasText: "Meatspace server rewrite" });
  const layout = await long.evaluate((row) => {
    const text = row.querySelector<HTMLElement>(".ms-row-text");
    const slots = [...row.querySelectorAll<HTMLElement>(":scope > .ms-icon")];
    const r = row.getBoundingClientRect();
    return {
      truncated: text ? text.scrollWidth > text.clientWidth : false,
      ellipsis: text ? getComputedStyle(text).textOverflow : "",
      slotsFirst: slots.every((s) => text && s.getBoundingClientRect().right <= text.getBoundingClientRect().left),
      slotsSquare: slots.every((s) => s.getBoundingClientRect().width === r.height),
      inside: [...row.children].every((c) => c.getBoundingClientRect().right <= r.right + 0.5),
    };
  });
  expect(layout).toEqual({ truncated: true, ellipsis: "ellipsis", slotsFirst: true, slotsSquare: true, inside: true });
  await box.screenshot({ path: info.outputPath("rows.png") });
});

test("⋯ shows on hover on desktop and always on touch", async ({ page }, info) => {
  await openRows(page);
  if (info.project.name === "phone") {
    expect(await opacity(page, "Landing page")).toBe("1");
    // The long row keeps its ⋯ in view, and a tap on it opens the row's menu, not the row.
    const long = page.locator(".ms-row", { hasText: "Meatspace server rewrite" });
    expect(await opacity(page, "Meatspace server rewrite")).toBe("1");
    await long.getByRole("button", { name: "More" }).tap();
    await page.getByRole("menuitem", { name: "Move to…" }).tap();
    await expect(page.getByText("Opened: nothing yet · Move to… on Meatspace server rewrite")).toBeVisible();
    return;
  }
  expect(await opacity(page, "Landing page")).toBe("0");
  await page.locator(".ms-row", { hasText: "Landing page" }).hover();
  expect(await opacity(page, "Landing page")).toBe("1");
});

test("Tab reaches each openable row and Enter opens it", async ({ page }) => {
  const box = await openRows(page);
  const open = box.getByRole("button", { name: "Design", exact: true });
  await open.focus();
  // Tab goes on to that row's ⋯, then to the next row's chevron and its text.
  await page.keyboard.press("Tab");
  await expect(box.locator(".ms-row", { hasText: "Design" }).getByRole("button", { name: "More" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(box.getByRole("button", { name: "Server", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(box.getByText("Opened: Server")).toBeVisible();
  // A click anywhere on the row opens it, but its own controls don't.
  const row = box.locator(".ms-row", { hasText: "Landing page" });
  const r = await row.boundingBox();
  if (r) await page.mouse.click(r.x + r.width - 2 * r.height, r.y + r.height / 2);
  await expect(box.getByText("Opened: Landing page")).toBeVisible();
  await box.locator(".ms-row", { hasText: "Design" }).getByRole("button", { name: "Show subspaces" }).click();
  await expect(box.getByText("Opened: Landing page · chevron on Design")).toBeVisible();
  // So does the state dot, which shows its word as a tooltip.
  await box.locator(".ms-row", { hasText: "Server" }).getByRole("img", { name: "working" }).click();
  await expect(box.getByText("Opened: Landing page · chevron on Design")).toBeVisible();
  // A disabled row doesn't open.
  await expect(box.getByRole("button", { name: "Archive (disabled)" })).toBeDisabled();
});

const rowNamed = (page: Page, name: string) =>
  page
    .locator(".cp-rows")
    .first()
    .locator(".ms-row")
    .filter({ has: page.locator(".ms-row-text").getByText(name, { exact: true }) });

test("Tab walks every openable row in order, skipping the disabled and plain ones, and Enter opens each", async ({
  page,
}) => {
  const box = await openRows(page);
  // Row text, then what the demo reports when it opens.
  const openable: [string, string][] = [
    ["Meatspace", "Meatspace"],
    ["Design", "Design"],
    ["Server", "Server"],
    ["Projects", "Projects"],
    ["Meatspace server rewrite", "Meatspace server rewrite"],
    ["Landing page", "Landing page"],
    ["Notes on the reporting", "Notes"],
  ];
  await box.getByRole("button", { name: "Meatspace", exact: true }).focus();
  const reached: string[] = [];
  for (let i = 0; i < 20 && reached.length < openable.length; i++) {
    if (i > 0) await page.keyboard.press("Tab");
    const text = await page.evaluate(() => {
      const a = document.activeElement;
      return a?.classList.contains("ms-row-open") ? (a.textContent ?? "") : null;
    });
    if (text === null) continue;
    const [prefix, label] = openable[reached.length];
    expect(text.startsWith(prefix)).toBe(true);
    reached.push(text);
    await page.keyboard.press("Enter");
    await expect(box.locator(".cp-muted")).toHaveText(new RegExp(`^Opened: ${label}`));
  }
  expect(reached).toHaveLength(openable.length);
});

test("variants: selected fill, raised root, muted breadcrumb, dimmed disabled", async ({ page }) => {
  await openRows(page);
  const style = (name: string) =>
    rowNamed(page, name).evaluate((e) => {
      const s = getComputedStyle(e);
      return { bg: s.backgroundColor, shadow: s.boxShadow, color: s.color, opacity: s.opacity };
    });
  const plain = await style("Landing page");
  const selected = await style("Server");
  expect(selected.bg).not.toBe(plain.bg);
  const raised = await style("Meatspace");
  expect(raised.bg).not.toBe(plain.bg);
  expect(raised.bg).not.toBe(selected.bg);
  expect((await style("Home › Projects › Shippable › Meatspace › Server")).color).not.toBe(plain.color);
  expect(Number((await style("Archive (disabled)")).opacity)).toBeLessThan(1);
  await expect(rowNamed(page, "Server").getByRole("button", { name: "Server" })).toHaveAttribute(
    "aria-current",
    "true",
  );
});
