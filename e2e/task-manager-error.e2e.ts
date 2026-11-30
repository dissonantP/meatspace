import { expect, test } from "@playwright/test";

// Task 175: a reply the task manager can't read shows one line, not the parser's JSON.
test("a task manager reply it can't read shows a one-line error with Retry", async ({ page }) => {
  await page.route("/api/system?programs", (route) => route.fulfill({ json: { cpu: 0.1, cores: 4 } }));
  await page.goto("/");
  await page
    .locator(".ms-statusbar")
    .getByRole("button", { name: /^CPU \d+%/ })
    .click();
  const alert = page.getByRole("dialog", { name: "Task manager" }).getByRole("alert");
  await expect(alert.locator(".ms-state-message")).toHaveText("Unexpected reply from the server at memory");
  await expect(alert.getByRole("button", { name: "Retry" })).toBeVisible();
});
