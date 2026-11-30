import { expect, test } from "@playwright/test";

// The QA flow of task 086: the item API is gone from the running server (reads and writes),
// while the spaces API that replaced it still answers.
test("the item routes are gone and the spaces API answers", async ({ page }) => {
  for (const path of ["/api/items", "/api/items/x", "/api/docs", "/api/briefing", "/api/settings/docs"]) {
    expect((await page.request.get(path)).status(), path).toBe(404);
  }
  await page.goto("/");
  // The browser's own request would carry the origin, which the CSRF check wants.
  const origin = new URL(page.url()).origin;
  expect((await page.request.post("/api/items", { data: { title: "x" }, headers: { origin } })).status()).toBe(404);
  expect((await page.request.get("/api/spaces")).ok()).toBe(true);
});
