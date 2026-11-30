import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";

// QA for task 175: a reply the UI can't read shows ErrorState's one line, not the parser's JSON, in the
// task manager and other views that load data (the tasks table, the space summary, the delete dialog).

// Screenshots for QA to look at, kept out of test-results (which each run clears).
const SHOTS = process.env.QA_SHOTS ?? "test-results";
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(SHOTS, `${test.info().project.name}-${name}.png`) });

/** The alert shows exactly `text`, one sentence with no JSON or line breaks in it, and a Retry button. */
async function oneLine(alert: Locator, text: string) {
  const message = alert.locator(".ms-state-message");
  await expect(message).toHaveText(text);
  const raw = (await message.textContent()) ?? "";
  expect(raw).not.toMatch(/[{}[\]"\n]|\bexpected|invalid_type/);
  await expect(alert.getByRole("button", { name: "Retry" })).toBeVisible();
}

async function newSpace(page: Page, name: string) {
  const res = await page.request.post("/api/spaces", { data: { name } });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as { id: string; name: string };
}
const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

const openTaskManager = (page: Page) =>
  page
    .locator(".ms-statusbar")
    .getByRole("button", { name: /^CPU \d+%/ })
    .click();

test("task manager: a reply missing a field shows one line naming it, and Retry recovers", async ({ page }) => {
  await page.route("/api/system?programs", (route) =>
    route.fulfill({ json: { cpu: 0.1, cores: 4, memory: { used: 1, total: "lots" } } }),
  );
  await page.goto("/");
  await openTaskManager(page);
  const dialog = page.getByRole("dialog", { name: "Task manager" });
  await oneLine(dialog.getByRole("alert"), "Unexpected reply from the server at memory.total");
  await shot(page, "175-task-manager-error");

  await page.unroute("/api/system?programs");
  await dialog.getByRole("alert").getByRole("button", { name: "Retry" }).click();
  await expect(dialog.getByRole("alert")).toHaveCount(0);
  await expect(dialog.getByText(/^CPU \d+% of \d+ cores$/)).toBeVisible();
});

test("task manager: a reply wrong as a whole says so without a field", async ({ page }) => {
  await page.route("/api/system?programs", (route) => route.fulfill({ json: null }));
  await page.goto("/");
  await openTaskManager(page);
  await oneLine(
    page.getByRole("dialog", { name: "Task manager" }).getByRole("alert"),
    "Unexpected reply from the server",
  );
});

test("tasks table: a malformed tasks list shows one line, not JSON", async ({ page }) => {
  const space = await newSpace(page, unique("QA 175 tasks"));
  await page.route(/\/api\/tasks\?/, (route) => route.fulfill({ json: [{ id: 5 }] }));
  await page.goto(`/s/${space.id}`);
  await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name: "Schedules" }).click();
  const tasksAlert = page.getByRole("tabpanel", { name: "Schedules" }).getByRole("alert");
  await expect(tasksAlert.locator(".ms-state-message")).toHaveText(/^Unexpected reply from the server at 0\.\w+$/);
  await oneLine(tasksAlert, (await tasksAlert.locator(".ms-state-message").textContent()) ?? "");
  await shot(page, "175-tasks-table-error");
});

test("space summary: a malformed summary shows one line, not JSON", async ({ page }) => {
  const space = await newSpace(page, unique("QA 175 summary"));
  await page.route(new RegExp(`/api/spaces/${space.id}/summary(\\?|$)`), (route) =>
    route.fulfill({ json: { since: 3 } }),
  );
  await page.goto(`/s/${space.id}`);
  await page.getByRole("tablist", { name: "Space" }).getByRole("tab", { name: "Summary" }).click();
  const alert = page.getByRole("tabpanel", { name: "Summary" }).getByRole("alert");
  await expect(alert).toBeVisible();
  const text = (await alert.locator(".ms-state-message").textContent()) ?? "";
  expect(text).toMatch(/^Couldn’t load the summary: Unexpected reply from the server at \w[\w.]*$/);
  await oneLine(alert, text);
  await shot(page, "175-summary-error");
});

test("delete dialog: a malformed deletion check shows one line and keeps Delete disabled", async ({ page }) => {
  const space = await newSpace(page, unique("QA 175 delete"));
  await page.route(`/api/spaces/${space.id}/deletion`, (route) => route.fulfill({ json: { subspaces: "two" } }));
  await page.goto(`/s/${space.id}`);
  await page.getByRole("region", { name: space.name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menu", { name: "More" }).getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog", { name: `Delete ${space.name}?` });
  await oneLine(dialog.getByRole("alert"), "Unexpected reply from the server at subspaces");
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeDisabled();
  await shot(page, "175-delete-dialog-error");

  await page.unroute(`/api/spaces/${space.id}/deletion`);
  await dialog.getByRole("alert").getByRole("button", { name: "Retry" }).click();
  await expect(dialog.getByRole("button", { name: "Delete" })).toBeEnabled();
});
