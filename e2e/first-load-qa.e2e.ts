import { expect, type Page, test } from "@playwright/test";

// QA flows for the first load (task 159), beyond e2e/first-load.e2e.ts.

/**
 * Holds every API call until the returned function is called, but the first-run check: it decides
 * between the shell and the login screens.
 */
async function holdApi(page: Page) {
  let answer = () => {};
  const answered = new Promise<void>((resolve) => {
    answer = resolve;
  });
  await page.route("**/api/**", async (route) => {
    if (!route.request().url().endsWith("/api/setup")) await answered;
    await route.continue();
  });
  return answer;
}

test("a space's own URL shows the shell and loading state, then the space and its tree", async ({ page }) => {
  const name = `Deep link ${Date.now().toString(36)}`;
  const res = await page.request.post("/api/spaces", { data: { name } });
  const { id } = (await res.json()) as { id: string };
  const answer = await holdApi(page);
  await page.goto(`/s/${id}`);
  await expect(page.getByRole("banner").getByRole("button", { name: "Toggle spaces sidebar" })).toBeVisible();
  await expect(page.getByRole("status").first()).toHaveText("Loading…");
  await expect(page.getByRole("heading")).toHaveCount(0);

  answer();
  await expect(page.getByRole("heading", { name })).toBeVisible();
  await expect(page.getByRole("status")).toHaveCount(0);
});

test.describe("on a wider screen", () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) <= 700, "on a phone the navigator is closed at first");

  test("the navigator frame shows the loading state, then the tree", async ({ page }) => {
    const answer = await holdApi(page);
    await page.goto("/");
    const navigator = page.getByRole("complementary", { name: "Navigator" });
    await expect(navigator.getByRole("status")).toHaveText("Loading…");
    answer();
    await expect(navigator.getByRole("status")).toHaveCount(0);
    await expect(navigator.getByRole("button", { name: "local", exact: true })).toBeVisible();
  });
});

test.describe("logged out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the App sends you to the login page", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByLabel(/password/i)).toBeVisible();
    await expect(page.getByRole("banner")).toHaveCount(0);
  });
});
