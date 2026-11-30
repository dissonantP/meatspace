import { expect, test } from "@playwright/test";

// The first load shows the shell at once (task 159).

test("first load shows the top bar and navigator with the loading state until the API answers", async ({ page }) => {
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  // Only the first-run check goes through: it decides between the shell and the login screens.
  await page.route("**/api/**", async (route) => {
    if (!route.request().url().endsWith("/api/setup")) await answered;
    await route.continue();
  });
  await page.goto("/");
  await expect(page.getByRole("banner").getByRole("button", { name: "New space", exact: true })).toBeVisible();
  await expect(page.getByRole("status").first()).toHaveText("Loading…");

  answer();
  await expect(page.getByRole("status")).toHaveCount(0);
  await expect(
    page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Subspaces" }),
  ).toBeVisible();
});
