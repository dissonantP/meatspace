import { expect, type Page, test } from "@playwright/test";

type Tree = { id: string; name: string; children: Tree[] };

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const all = (t: Tree): Tree[] => [t, ...t.children.flatMap(all)];

async function makeSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

async function childrenOf(page: Page, id: string) {
  const tree = (await (await page.request.get("/api/spaces")).json()) as Tree;
  return all(tree)
    .find((s) => s.id === id)
    ?.children.map((c) => c.name);
}

test("rows are re-ordered by a drop between them and from the keyboard", async ({ page }, info) => {
  const phone = info.project.name === "phone";
  const n = {
    top: unique("Top"),
    a: unique("Ada"),
    b: unique("Bea"),
    c: unique("Cal"),
    other: unique("Else"),
    d: unique("Dot"),
  };
  const top = await makeSpace(page, n.top);
  await makeSpace(page, n.a, top);
  await makeSpace(page, n.b, top);
  await makeSpace(page, n.c, top);
  const other = await makeSpace(page, n.other, top);
  await makeSpace(page, n.d, other);
  await page.goto(`/s/${top}`);
  const toggle = page.getByRole("button", { name: "Toggle spaces sidebar" });
  if ((await toggle.getAttribute("aria-pressed")) !== "true") await toggle.click();
  const navigator = page.getByRole("complementary", { name: "Navigator" });
  const row = (name: string) => navigator.locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  for (const name of [n.top, n.other]) await navigator.getByRole("button", { name: `Expand ${name}` }).click();

  // Drags `name` to the top or bottom edge of `onto`, shooting the line on the way.
  const drop = async (name: string, onto: string, edge: "before" | "after", shot: string, lined = [onto, edge]) => {
    await row(onto).scrollIntoViewIfNeeded();
    const to = await row(onto).boundingBox();
    const from = await row(name).getByRole("button", { name, exact: true }).boundingBox();
    if (!to || !from) throw new Error("row not shown");
    const end = { x: to.x + 40, y: edge === "before" ? to.y + 3 : to.y + to.height - 3 };
    const start = { x: from.x + 10, y: from.y + from.height / 2 };
    if (phone) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
      await page.waitForTimeout(500);
      await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [end] });
      await expect(row(lined[0] as string)).toHaveAttribute("data-line", lined[1] as string);
      await page.screenshot({ path: info.outputPath(`${shot}.png`) });
      await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    } else {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y, { steps: 4 });
      await page.mouse.move(end.x + 1, end.y);
      await expect(row(lined[0] as string)).toHaveAttribute("data-line", lined[1] as string);
      await page.screenshot({ path: info.outputPath(`${shot}.png`) });
      await page.mouse.up();
    }
  };

  await drop(n.c, n.a, "before", "before");
  await expect.poll(() => childrenOf(page, top)).toEqual([n.c, n.a, n.b, n.other]);
  await drop(n.c, n.b, "after", "after");
  await expect.poll(() => childrenOf(page, top)).toEqual([n.a, n.b, n.c, n.other]);
  // Between another parent's rows: moved and placed at once; below an open row is above its first child.
  await drop(n.a, n.other, "after", "deeper", [n.d, "before"]);
  await expect.poll(() => childrenOf(page, other)).toEqual([n.a, n.d]);

  // Redrawn before a key, which steps from what shows.
  await expect(navigator.locator(".ms-row")).toContainText([n.b, n.c, n.other, n.a, n.d]);

  const bea = row(n.b).getByRole("button", { name: n.b, exact: true });
  await bea.press("Alt+Shift+ArrowDown");
  await expect.poll(() => childrenOf(page, top)).toEqual([n.c, n.b, n.other]);
  await expect(bea).toBeFocused();
  await bea.press("Alt+Shift+ArrowUp");
  await expect.poll(() => childrenOf(page, top)).toEqual([n.b, n.c, n.other]);
});

test("a finger held at the list's edge scrolls it, and never takes the space to the root", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "drags by touch");
  const top = await makeSpace(page, unique("Long"));
  const first = unique("First");
  await makeSpace(page, first, top);
  for (let i = 0; i < 30; i++) await makeSpace(page, unique(`Row ${i}`), top);
  await page.goto(`/s/${top}`);
  await page.getByRole("button", { name: "Toggle spaces sidebar" }).click();
  const navigator = page.getByRole("complementary", { name: "Navigator" });
  const open = navigator.getByRole("button", { name: /^Expand Long / }).last();
  if (await open.count()) await open.click();
  const name = navigator.getByRole("button", { name: first, exact: true });
  await name.scrollIntoViewIfNeeded();
  const from = await name.boundingBox();
  const list = navigator.locator(".ms-nav-tree");
  const box = await list.boundingBox();
  if (!from || !box) throw new Error("row not shown");
  const scrolled = () => list.evaluate((node) => node.scrollTop);
  const before = await scrolled();
  const cdp = await page.context().newCDPSession(page);
  const start = { x: from.x + 10, y: from.y + from.height / 2 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [start] });
  await page.waitForTimeout(500);
  const edge = { x: start.x, y: box.y + box.height - 3 };
  await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [edge] });
  await expect.poll(scrolled).toBeGreaterThan(before + 200);
  await expect(navigator.locator(".ms-nav-root-drop")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("scrolled.png") });
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  // Wherever in the list it landed, it wasn't taken to the root.
  const tree = (await (await page.request.get("/api/spaces")).json()) as { children: { name: string; root?: true }[] };
  expect(tree.children.filter((c) => c.root).map((c) => c.name)).not.toContain(first);
});
