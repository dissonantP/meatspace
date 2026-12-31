import { expect, test } from "@playwright/test";

// The QA flow of task 084: the App reads its tree from /api/spaces (never the old items), with
// Home as the tree's top; a new space shows under Home and is still there after a reload.
test("the App's tree is the spaces under Home, from /api/spaces only", async ({ page, viewport }) => {
  const read: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (path.startsWith("/api/")) read.push(path);
  });
  const name = `Fresh ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const res = await page.request.post("/api/spaces", { data: { name } });
  expect(res.ok()).toBe(true);
  const { id } = (await res.json()) as { id: string };

  const navigator = page.getByRole("complementary", { name: "Navigator" });
  const phone = (viewport?.width ?? 0) <= 700;
  for (const load of [() => page.goto("/"), () => page.reload()]) {
    await load();
    // On a phone the App opens on Home's view; the toggle shows the navigator in its place.
    if (phone) {
      await expect(page.getByRole("heading", { name: "local" })).toBeVisible();
      await page.getByRole("button", { name: "Toggle spaces sidebar" }).click();
    }
    // Home heads the tree, under the navigator's Tracker and Daily goals rows.
    await expect(
      navigator.locator(".ms-nav-tree .ms-row").first().getByRole("button", { name: "local", exact: true }),
    ).toBeVisible();
    await expect(navigator.getByRole("button", { name, exact: true })).toBeVisible();
  }
  expect(read).toContain("/api/spaces");
  expect(read.filter((p) => p.startsWith("/api/items") || p.startsWith("/api/agents"))).toEqual([]);

  await navigator.getByRole("button", { name, exact: true }).click();
  const view = page.getByRole("region", { name, exact: true });
  await expect(view.getByRole("heading", { name })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/s/${id}`));
  if (!phone)
    await expect(page.getByRole("navigation", { name: "Parent spaces" }).getByRole("link")).toHaveText(["local"]);
});
