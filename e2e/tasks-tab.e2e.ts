import { expect, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Task 459: a space's Tasks tab shows its own cards, and from there every space's.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

test("the Tasks tab shows the space's tasks, all tasks from there, and Back returns", async ({ page }) => {
  await page.goto("/");
  const origin = new URL(page.url()).origin;
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `Garden ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  const { id } = (await res.json()) as { id: string };
  const card = (title: string, space: string) => ({
    key: title,
    id: title,
    title,
    space: { id: space, name: "Garden" },
    status: "running",
  });
  let more: object[] = [];
  await page.route("**/api/requests?**", (route) => {
    const own = new URL(route.request().url()).searchParams.get("space") === id;
    const running = [card("Plant the beans", id), ...(own ? [] : [card("Fix the gate", "elsewhere")])];
    const done = [{ ...card("Order seed", id), status: "done" }];
    return route.fulfill({
      json: { blocked: [], running: [...running, ...more], queued: [], sleeping: [], done, older: false },
    });
  });

  await page.goto(`/s/${id}`);
  await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name: "Tasks" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/tracker$`));
  const panel = page.getByRole("tabpanel", { name: "Tasks" });
  await expect(panel.getByText("Plant the beans")).toBeVisible();
  await expect(panel.getByText("Fix the gate")).toBeHidden();

  await panel.getByRole("button", { name: "All tasks" }).click();
  await expect(panel.getByText("Fix the gate")).toBeVisible();
  await panel.getByRole("button", { name: "Back", exact: true }).click();
  await expect(panel.getByText("Fix the gate")).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/tracker$`));

  // The same board drops down over the chat, and closes from the arrow at the Tasks tab.
  await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name: "Chat" }).click();
  const button = page.getByRole("button", { name: "Task board" });
  const board = page.getByRole("region", { name: "Task board" });
  await expect(board).toBeHidden();
  const phone = (page.viewportSize()?.width ?? 0) < 700;
  await button.click();
  await expect(board.getByText("Plant the beans")).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
  await button.click();
  await expect(board).toBeHidden();
  // Tapping a card opens its details over the board: this chat is open already, so they don't lead to it.
  await button.click();
  await board.getByRole("button", { name: "Plant the beans" }).click();
  const details = page.getByRole("dialog", { name: "Plant the beans" });
  await expect(details.getByRole("button", { name: "Finish" })).toBeVisible();
  await expect(details.getByRole("button", { name: "Open chat" })).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(details).toBeHidden();
  await expect(board.getByText("Plant the beans")).toBeVisible();
  await button.click();
  // Its lower edge drags, and it's as tall as it was dragged to, remembered. A tap on it leaves it as tall as its cards.
  await button.click();
  const grab = board.getByRole("separator", { name: "Resize the task board" });
  const height = async () => Math.round((await board.boundingBox())?.height ?? 0);
  const saved = () => page.evaluate(() => localStorage.getItem("meatspace.boardHeight"));
  const dragDown = async () => {
    const box = await grab.boundingBox();
    if (!box) throw new Error("no grab");
    const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x, y + 120, { steps: 4 });
    await page.mouse.up();
    return x;
  };
  // Room for both drags: at a phone's height the banners over the space leave the board less than they ask for.
  const size = page.viewportSize();
  if (size && size.width <= 700) await page.setViewportSize({ width: size.width, height: 1100 });
  await grab.click();
  expect(await saved()).toBeNull();
  // Further than its cards need.
  const short = await height();
  await dragDown();
  expect(await height()).toBe(short + 120);
  more = Array.from({ length: 30 }, (_, i) => card(`Weed row ${i}`, id));
  // The next poll brings them.
  await expect(board.getByText("Weed row 29")).toBeAttached({ timeout: 10_000 });
  const dragged = await height();
  const x = await dragDown();
  expect(await height()).toBe(dragged + 120);
  await page.reload();
  await expect(grab).toBeVisible();
  await expect.poll(height).toBe(dragged + 120);
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeInViewport();
  // Dragged all the way up it stops at its lowest, its edge still there to pull.
  const low = await grab.boundingBox();
  if (!low) throw new Error("no grab");
  await page.mouse.move(x, low.y + low.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, 0, { steps: 4 });
  await page.mouse.up();
  expect(await height()).toBeGreaterThan(0);
  expect(await height()).toBeLessThan(dragged + 120);
  await expect(grab).toBeInViewport();
  await button.click();
  // It stays open through other tabs, another space (whose own board stays closed) and a reload, until it's closed.
  await button.click();
  await expect(board).toBeVisible();
  for (const name of ["Summary", "Chat"]) {
    await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name }).click();
    await expect(board).toBeVisible();
  }
  const made = await page.request.post("/api/spaces", {
    headers: { origin },
    data: { name: `Greenhouse ${Date.now().toString(36)}-${test.info().workerIndex}` },
  });
  expect(made.ok()).toBe(true);
  const other = (await made.json()) as { id: string };
  await page.goto(`/s/${other.id}`);
  await expect(button).toBeVisible();
  await expect(board).toBeHidden();
  await page.goBack();
  await expect(board.getByText("Plant the beans")).toBeVisible();
  await page.reload();
  await expect(board.getByText("Plant the beans")).toBeVisible();
  await button.click();
  await expect(board).toBeHidden();
  await page.request.delete(`/api/spaces/${other.id}`, { headers: { origin } });
  // In view without scrolling the tabs, on a folded phone too. The tab's name opens the page, and the board is gone there.
  if (phone) await page.setViewportSize({ width: 344, height: 882 });
  await page.goto(`/s/${id}`);
  await expect(button).toBeInViewport({ ratio: 0.9 });
  await button.click();
  await expect(board).toBeVisible();
  // There what's finished is a strip until it's tapped.
  if (phone) {
    await expect(board.getByText("Order seed")).toBeHidden();
    await board.getByRole("button", { name: "Done 1" }).click();
  }
  await expect(board.getByText("Order seed")).toBeVisible();
  await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name: "Tasks" }).click();
  await expect(panel.getByText("Plant the beans")).toBeVisible();
  await expect(board).toBeHidden();

  await page.request.delete(`/api/spaces/${id}`, { headers: { origin } });
});

test("a board opened again shows as it was last, until the server answers", async ({ page }) => {
  const card = (title: string, status: string) => ({
    key: "a",
    id: "a",
    title,
    space: { id: "a", name: "Garden" },
    status,
  });
  const empty = { blocked: [], running: [], queued: [], sleeping: [], done: [], older: false };
  let board: object = { ...empty, done: [card("Plant the beans", "done")] };
  let answer = () => {};
  let answered = Promise.resolve();
  await page.route("**/api/requests?**", async (route) => {
    await answered;
    await route.fulfill({ json: board });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/tracker");
  await expect(page.getByText("Plant the beans")).toBeInViewport();
  answered = new Promise((resolve) => {
    answer = resolve;
  });
  await page.reload();
  await expect(page.getByText("Plant the beans")).toBeInViewport();
  // An edit starts from what the card says now. What's first in the new board is in view.
  await page.getByRole("region", { name: "Done" }).getByRole("button", { name: "Plant the beans" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Edit" }).click();
  await expect(page.getByRole("dialog", { name: "Edit card" })).toBeHidden();
  board = { ...empty, blocked: [card("Water the beans", "blocked")] };
  answer();
  const dialog = page.getByRole("dialog", { name: "Edit card" });
  await expect(dialog.getByRole("textbox")).toHaveValue("Water the beans");
  await page.keyboard.press("Escape");
  // The card under it left the board's Done column for Blocked, and its details are still its own.
  await page.keyboard.press("Escape");
  await expect(page.getByText("Water the beans")).toBeInViewport();
  await expect(page.getByText("Plant the beans")).toBeHidden();
});

test("an empty board drags taller by touch, and a short window still shows the message box", async ({ page }) => {
  // Before the page lays out, so it's laid out for a finger.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await page.goto("/");
  const origin = new URL(page.url()).origin;
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `Shed ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  const { id } = (await res.json()) as { id: string };
  await page.route("**/api/requests?**", (route) =>
    route.fulfill({ json: { blocked: [], running: [], queued: [], sleeping: [], done: [], older: false } }),
  );
  await page.goto(`/s/${id}`);
  await page.getByRole("button", { name: "Task board" }).click();
  const board = page.getByRole("region", { name: "Task board" });
  const grab = board.getByRole("separator", { name: "Resize the task board" });
  const height = async () => Math.round((await board.boundingBox())?.height ?? 0);
  await expect(grab).toBeVisible();
  const short = await height();
  const box = await grab.boundingBox();
  if (!box) throw new Error("no grab");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  const touch = (type: "touchStart" | "touchMove" | "touchEnd", to?: number) =>
    cdp.send("Input.dispatchTouchEvent", { type, touchPoints: to === undefined ? [] : [{ x, y: to }] });
  await touch("touchStart", y);
  for (const by of [30, 60, 90, 120]) await touch("touchMove", y + by);
  await touch("touchEnd");
  await expect.poll(height).toBe(short + 120);

  // A height saved on a tall window, opened on a short one.
  await page.evaluate(() => localStorage.setItem("meatspace.boardHeight", "900"));
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 1440, height: 500 });
  await page.reload();
  // The reload leaves it open.
  await expect(grab).toBeInViewport({ ratio: 0.9 });
  await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeInViewport({ ratio: 1 });

  // While the cards haven't come, the edge is at the dragged board's bottom too.
  await page.route("**/api/requests?**", () => {});
  await page.evaluate((space) => {
    localStorage.clear();
    localStorage.setItem("meatspace.boardHeight", "200");
    localStorage.setItem(`meatspace.boardOpen.${space}`, "1");
  }, id);
  await page.setViewportSize({ width: page.viewportSize()?.width ?? 1440, height: 900 });
  await page.reload();
  const gap = async () => {
    const [outer, inner] = [await board.boundingBox(), await grab.boundingBox()];
    return outer && inner ? Math.round(outer.y + outer.height - inner.y - inner.height) : undefined;
  };
  await expect.poll(gap).toBe(0);

  await page.request.delete(`/api/spaces/${id}`, { headers: { origin } });
});
