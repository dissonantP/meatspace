import { expect, test } from "@playwright/test";

test("why the background work can't be seen wraps rather than being cut off", async ({ page }, info) => {
  const why =
    "Can't see what runs in the background: what ran in this space's sessions on the other machine isn't readable from here.";
  await page.route(/\/agent\/work$/, (route) =>
    route.fulfill({ json: { workflows: [], subagents: [], unavailable: why } }),
  );
  const created = await page.request.post("/api/spaces", { data: { name: `Unavailable ${Date.now()}` } });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  await page.getByRole("tab", { name: "Chat" }).click();
  const line = page.getByText(why, { exact: true });
  await expect(line).toBeVisible();
  expect(await line.evaluate((e) => e.scrollWidth <= e.clientWidth && e.scrollHeight <= e.clientHeight)).toBe(true);
  await page.screenshot({ path: info.outputPath("shot-unavailable.png") });
});
