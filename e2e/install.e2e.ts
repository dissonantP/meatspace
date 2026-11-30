import { expect, type Page, test } from "@playwright/test";

// Installing the App (192): a manifest with its icons, the service worker on every load, and the
// browser itself finding nothing in the way, logged in or out.

/** What Chromium says stops the page being installed; none means it can be. */
async function installabilityErrors(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  const { installabilityErrors } = await cdp.send("Page.getInstallabilityErrors");
  return installabilityErrors.map((e) => e.errorId);
}

// The browser decides the same at any size.
test.skip(({ viewport }) => viewport?.width !== 1440, "laptop only");

test("the manifest opens it in its own window, with its icons", async ({ page }) => {
  const res = await page.request.get("/manifest.webmanifest");
  expect(res.ok()).toBe(true);
  const manifest = (await res.json()) as {
    display: string;
    start_url: string;
    icons: { src: string; sizes: string }[];
  };
  expect(manifest).toMatchObject({ name: "Meatspace", display: "standalone", start_url: "/" });
  expect(manifest.icons.map((i) => i.sizes)).toEqual(["192x192", "512x512"]);
  for (const src of [...manifest.icons.map((i) => i.src), "/apple-touch-icon.png"]) {
    const icon = await page.request.get(src);
    expect(icon.headers()["content-type"], src).toBe("image/png");
  }
});

test("logged in, the worker is registered and the browser can install it", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => navigator.serviceWorker.ready);
  await expect.poll(() => installabilityErrors(page)).toEqual([]);
});

test.describe("logged out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the login page can be installed too", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByRole("button", { name: /Log in/i })).toBeVisible();
    await page.evaluate(() => navigator.serviceWorker.ready);
    await expect.poll(() => installabilityErrors(page)).toEqual([]);
  });
});
