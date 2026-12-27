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
  });
  await page.route("**/api/requests?**", (route) => {
    const own = new URL(route.request().url()).searchParams.get("space") === id;
    const queued = [card("Plant the beans", id), ...(own ? [] : [card("Fix the gate", "elsewhere")])];
    return route.fulfill({ json: { blocked: [], working: [], queued, done: [], older: false } });
  });

  const added = await page.request.post(`/api/spaces/${id}/task-list`, {
    headers: { origin },
    data: { text: "Order seed trays" },
  });
  expect(added.ok()).toBe(true);

  await page.goto(`/s/${id}`);
  await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name: "Tasks" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/tracker$`));
  const panel = page.getByRole("tabpanel", { name: "Tasks" });
  await expect(panel.getByText("Plant the beans")).toBeVisible();
  await expect(panel.getByText("Fix the gate")).toBeHidden();
  await expect(panel.getByRole("region", { name: "Task list" })).toHaveCount(0);

  await panel.getByRole("button", { name: "All tasks" }).click();
  await expect(panel.getByText("Fix the gate")).toBeVisible();
  await panel.getByRole("button", { name: "Back", exact: true }).click();
  await expect(panel.getByText("Fix the gate")).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/tracker$`));

  await page.request.delete(`/api/spaces/${id}`, { headers: { origin } });
});
