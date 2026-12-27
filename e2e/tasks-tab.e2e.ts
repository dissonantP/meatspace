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
    status: "open",
  });
  await page.route("**/api/requests?**", (route) => {
    const own = new URL(route.request().url()).searchParams.get("space") === id;
    const open = [card("Plant the beans", id), ...(own ? [] : [card("Fix the gate", "elsewhere")])];
    return route.fulfill({ json: { blocked: [], open, queued: [], sleeping: [], done: [], older: false } });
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

  // The same board drops down over the chat, and closes from the arrow at the Tasks tab, by Back or by tapping a card of this chat.
  await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name: "Chat" }).click();
  const button = page.getByRole("button", { name: "Task board" });
  const board = page.getByRole("region", { name: "Task board" });
  await expect(board).toBeHidden();
  for (const close of [() => button.click(), () => page.goBack(), () => board.getByText("Plant the beans").click()]) {
    await button.click();
    await expect(board.getByText("Plant the beans")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Message", exact: true })).toBeVisible();
    await close();
    await expect(board).toBeHidden();
  }
  // Going to another tab leaves it behind, also when you come back.
  await button.click();
  await expect(board).toBeVisible();
  for (const name of ["Summary", "Chat"]) {
    await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name }).click();
    await expect(board).toBeHidden();
  }
  // In view without scrolling the tabs, on a folded phone too. The tab's name opens the page, and the board is gone there.
  if ((page.viewportSize()?.width ?? 0) < 700) await page.setViewportSize({ width: 344, height: 882 });
  await page.goto(`/s/${id}`);
  await expect(button).toBeInViewport({ ratio: 0.9 });
  await button.click();
  await expect(board).toBeVisible();
  await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name: "Tasks" }).click();
  await expect(panel.getByText("Plant the beans")).toBeVisible();
  await expect(board).toBeHidden();

  await page.request.delete(`/api/spaces/${id}`, { headers: { origin } });
});
