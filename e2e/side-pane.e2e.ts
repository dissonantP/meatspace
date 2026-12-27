import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { projectsFixture } from "../playwright.config";
import { pin, unpinAll } from "./pins";

// The pane beside the chat on a wide screen (191): which tab it shows is picked in its own strip and
// kept, and its edge drags to resize it.

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A space with a folder of its own holding a text file. */
async function newSpace(page: Page) {
  const name = unique("Side");
  const path = join(projectsFixture, name.replace(/\s/g, "-"));
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, "notes.txt"), "side notes\n");
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { folder: { kind: "existing", path } } },
  });
  expect(res.ok(), await res.text()).toBe(true);
  return { id: ((await res.json()) as { id: string }).id, name };
}

const side = (page: Page) => page.getByRole("region", { name: "Beside the chat" });
const width = async (page: Page) => Math.round((await side(page).boundingBox())?.width ?? 0);

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => {
    localStorage.removeItem("meatspace.sideTab");
    localStorage.removeItem("meatspace.sideWidth");
    localStorage.removeItem("meatspace.sideSpace");
    localStorage.removeItem("meatspace.sideClosed");
  });
});

test.afterEach(({ page }) => unpinAll(page));

test("a wide screen shows Summary beside the chat; another tab picked there is kept; only beside the chat", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "wide", "Only a wide screen has the room.");
  const { id, name } = await newSpace(page);
  await page.goto(`/s/${id}`);
  const strip = page.getByRole("tablist", { name: "Beside the chat" });
  await expect(strip.getByRole("tab", { name: "Summary", selected: true })).toBeVisible();
  await expect(strip.getByRole("tab", { name: "Chat" })).toHaveCount(0);
  await expect(page.getByRole("tabpanel", { name: "Chat" })).toBeVisible();
  // Its strip is on the space's strip's row, over the pane, not a row of sub-tabs under it.
  const spaceStrip = await page.getByRole("tablist", { name: "Space", exact: true }).boundingBox();
  const [own, pane] = [await strip.boundingBox(), await side(page).boundingBox()];
  expect(Math.round(own?.y ?? 0)).toBe(Math.round(spaceStrip?.y ?? -1));
  expect(Math.abs((own?.x ?? 0) - (pane?.x ?? 0))).toBeLessThanOrEqual(2);
  // By default the chat keeps its column and the pane has the rest.
  const chat = await page.getByRole("tabpanel", { name: "Chat" }).boundingBox();
  expect(chat?.width ?? 0).toBeLessThan(1000);
  await page.screenshot({ path: info.outputPath("summary.png") });

  // Files beside the chat: a file opens there, and the URL stays the chat's.
  await strip.getByRole("tab", { name: "Files" }).click();
  await side(page).getByRole("button", { name: "notes.txt", exact: true }).click();
  await expect(side(page).locator(".ms-code .ProseMirror")).toContainText("side notes");
  await expect(page).toHaveURL(new RegExp(`/s/${id}$`));
  await page.screenshot({ path: info.outputPath("files.png") });

  // Kept after a reload.
  await strip.getByRole("tab", { name: "Workflows" }).click();
  await page.reload();
  await expect(strip.getByRole("tab", { name: "Workflows", selected: true })).toBeVisible();
  await expect(side(page).getByRole("tabpanel", { name: "Workflows" })).toBeVisible();

  // Another tab in the space's strip takes the whole width.
  await page
    .getByRole("region", { name, exact: true })
    .getByRole("tablist", { name: "Space" })
    .getByRole("tab", { name: "Files" })
    .click();
  await expect(side(page)).toHaveCount(0);
});

test("the pane's edge drags it wider and narrower, and the width is kept", async ({ page }, info) => {
  test.skip(info.project.name !== "wide", "Only a wide screen has the room.");
  const { id } = await newSpace(page);
  await page.goto(`/s/${id}`);
  const edge = side(page).locator(".ms-side-grab");
  const left = async () => (await side(page).boundingBox())?.x ?? 0;
  const dragTo = async (to: number) => {
    const box = await edge.boundingBox();
    if (!box) throw new Error("no edge");
    const y = box.y + box.height / 2;
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(to, y, { steps: 8 });
    await page.mouse.up();
  };
  /** The pane's edge follows the pointer. */
  const edgeAt = (x: number) => expect.poll(async () => Math.abs((await left()) - x)).toBeLessThanOrEqual(1);
  const start = await left();
  await dragTo(start - 200);
  await edgeAt(start - 200);
  await dragTo(start - 50);
  await edgeAt(start - 50);
  const dragged = await width(page);
  await page.reload();
  await expect.poll(() => width(page)).toBe(dragged);
  // Never narrower than its minimum, nor so wide the chat goes.
  await dragTo((page.viewportSize()?.width ?? 0) - 350);
  const least = await width(page);
  expect(least).toBeGreaterThan(400);
  await dragTo(0);
  const chat = await page.getByRole("tabpanel", { name: "Chat" }).boundingBox();
  expect(chat?.width ?? 0).toBeGreaterThan(250);
});

test("the pane closes by its button or a drag past its narrowest, and stays closed until opened", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "wide", "Only a wide screen has the room.");
  const { id } = await newSpace(page);
  await page.goto(`/s/${id}`);
  const chat = page.getByRole("tabpanel", { name: "Chat" });
  const open = page.getByRole("button", { name: "Open the right panel" });
  const close = page.getByRole("button", { name: "Close the right panel" });
  const before = await width(page);
  const at = await close.boundingBox();
  await close.click();
  await expect(side(page)).toHaveCount(0);
  // The same button, in the same place, opens it again.
  expect(await open.boundingBox()).toEqual(at);
  await expect(open).toBeFocused();
  expect((await chat.boundingBox())?.width ?? 0).toBeGreaterThan(before);
  await page.screenshot({ path: info.outputPath("closed.png") });
  await page.reload();
  await expect(open).toBeVisible();
  await expect(side(page)).toHaveCount(0);
  await open.click();
  await expect.poll(() => width(page)).toBe(before);

  // One quick move to just above its narrowest doesn't close it.
  const edge = await side(page).locator(".ms-side-grab").boundingBox();
  if (!edge) throw new Error("no edge");
  await page.mouse.move(edge.x + edge.width / 2, edge.y + edge.height / 2);
  await page.mouse.down();
  await page.mouse.move((page.viewportSize()?.width ?? 0) - 600, edge.y + edge.height / 2);
  await page.mouse.up();
  await expect.poll(() => width(page)).toBeLessThan(before);
  const narrowed = await width(page);

  // Dragged to the screen's edge it closes, and opens at the width it had.
  const box = await side(page).locator(".ms-side-grab").boundingBox();
  if (!box) throw new Error("no edge");
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move((page.viewportSize()?.width ?? 0) - 2, box.y + box.height / 2, { steps: 8 });
  await page.mouse.up();
  await expect(side(page)).toHaveCount(0);
  await open.click();
  await expect.poll(() => width(page)).toBe(narrowed);
});

test("a laptop, a tablet and a phone have no pane beside the chat", async ({ page }, info) => {
  test.skip(info.project.name === "wide", "The wide screen has one.");
  const { id } = await newSpace(page);
  await page.goto(`/s/${id}`);
  await expect(page.getByRole("tabpanel", { name: "Chat" })).toBeVisible();
  await expect(side(page)).toHaveCount(0);
});

test("the text box ending the pane's tab row puts the whole pane on another space, and a pin dropped on the pane does the same", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "wide", "Only a wide screen has the room.");
  const [a, b] = [await newSpace(page), await newSpace(page)];
  await pin(page, b.id);
  await page.goto(`/s/${a.id}`);
  const strip = page.getByRole("tablist", { name: "Beside the chat" });
  // No "Space" tab; the box shows the space the pane is on.
  await expect(strip.getByRole("tab", { name: "Space", exact: true })).toHaveCount(0);
  const box = page.getByRole("combobox", { name: "Space in the pane" });
  await expect(box).toHaveValue(a.name);
  await box.fill(b.name);
  await page.getByRole("option", { name: new RegExp(b.name) }).click();
  // The whole pane is that space: its tabs include Chat, and Files shows its folder.
  await expect(box).toHaveValue(b.name);
  await expect(strip.getByRole("tab", { name: "Chat", selected: true })).toBeVisible();
  // The main pane has the same box, still on its own space; a button returns the pane to following it.
  await expect(page.getByRole("combobox", { name: "Space in the main pane" })).toHaveValue(a.name);
  await expect(page.getByRole("button", { name: `Follow ${a.name}` })).toBeVisible();
  await strip.getByRole("tab", { name: "Files" }).click();
  await expect(side(page).getByRole("button", { name: "notes.txt", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("picked.png") });
  // Kept across a reload.
  await page.reload();
  await expect(box).toHaveValue(b.name);
  // The Follow button returns the pane to the main pane's space.
  await page.getByRole("button", { name: `Follow ${a.name}` }).click();
  await expect(box).toHaveValue(a.name);
  await expect(strip.getByRole("tab", { name: "Chat" })).toHaveCount(0);
  // Picking the current space returns it too.
  await box.fill(b.name);
  await page.getByRole("option", { name: new RegExp(b.name) }).click();
  await box.fill(a.name);
  await page.getByRole("option", { name: new RegExp(a.name) }).click();
  await expect(box).toHaveValue(a.name);
  // Dragging a pin onto the pane does the same.
  await page
    .getByRole("navigation", { name: "Pinned" })
    .getByRole("button", { name: `${b.name}, Chat`, exact: true })
    .dragTo(side(page));
  await expect(box).toHaveValue(b.name);
  await expect(strip.getByRole("tab", { name: "Chat" })).toBeVisible();
  // Picking a space in the main pane's box opens it there.
  await page.getByRole("combobox", { name: "Space in the main pane" }).fill(b.name);
  await page.getByRole("option", { name: new RegExp(b.name) }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${b.id}`));
});
