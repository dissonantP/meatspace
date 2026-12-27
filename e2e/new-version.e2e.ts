import { expect, test } from "@playwright/test";

// A page left from before a deploy (task 482).

test("a page older than the server's build reloads once, then says there's a new version", async ({ page }, info) => {
  const newer = '<script type="module" src="/assets/index-newer.js"></script>';
  await page.route(/\/$/, (route) =>
    route.request().resourceType() === "fetch"
      ? route.fulfill({ body: newer, contentType: "text/html" })
      : route.continue(),
  );
  let loads = 0;
  page.on("load", () => loads++);
  await page.goto("/");
  await expect.poll(() => loads).toBe(2);
  await expect(page.getByText("There's a new version of Meatspace")).toBeVisible();
  await page.screenshot({ path: info.outputPath("new-version.png") });
  await page.getByRole("button", { name: "Reload" }).click();
  await expect.poll(() => loads).toBe(3);
});
