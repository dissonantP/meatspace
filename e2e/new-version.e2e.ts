import { expect, type Page, test } from "@playwright/test";
import { SITE_SANDBOX } from "../shared/src/origin";
import { serveSites, stopSites } from "./client-sites";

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

// A page with a frame it can't look into (task 497).

test.describe.configure({ timeout: 90_000 });
// A health check may still be on its way through the route as a test ends.
test.afterEach(({ page }) => page.unrouteAll({ behavior: "ignoreErrors" }));

/** Opens the app; calling what's returned deploys: the server restarts and serves a newer build. */
async function openBeforeDeploy(page: Page) {
  let deployed = false;
  await page.route(/\/$/, (route) =>
    deployed && route.request().resourceType() === "fetch"
      ? route.fulfill({
          body: '<script type="module" src="/assets/index-newer.js"></script>',
          contentType: "text/html",
        })
      : route.continue(),
  );
  await page.route("**/api/health", async (route) => {
    const response = await route.fetch();
    const health = await response.json();
    await route.fulfill({ response, json: deployed ? { ...health, bootId: "after-the-deploy" } : health });
  });
  let loads = 0;
  page.on("load", () => loads++);
  await page.goto("/");
  return {
    deploy: () => {
      deployed = true;
    },
    loads: () => loads,
  };
}

/** Puts a Site of another machine in the app's page, as its Site tab frames it, served by a real client. */
async function frameOtherSite(page: Page) {
  const { addressOf } = await serveSites({ "index.html": "<!doctype html><textarea></textarea>" });
  await page.evaluate(
    ([sandbox, src]) => {
      const frame = document.createElement("iframe");
      frame.title = "other";
      frame.setAttribute("sandbox", sandbox as string);
      frame.src = src as string;
      document.body.prepend(frame);
    },
    [SITE_SANDBOX, await addressOf()],
  );
  const field = page.frameLocator('iframe[title="other"]').locator("textarea");
  await expect(field).toBeVisible();
  return field;
}

test.describe("with a Site of another machine open", () => {
  test.afterEach(stopSites);

  test("the page reloads after a deploy when nothing was typed in it", async ({ page }) => {
    const app = await openBeforeDeploy(page);
    await frameOtherSite(page);
    app.deploy();
    await expect.poll(app.loads, { timeout: 30_000 }).toBe(2);
  });

  test("one that can't answer doesn't keep the page while it was never gone into", async ({ page }) => {
    const app = await openBeforeDeploy(page);
    await page.evaluate((sandbox) => {
      const frame = document.createElement("iframe");
      frame.setAttribute("sandbox", sandbox);
      frame.srcdoc = "<textarea></textarea>";
      document.body.prepend(frame);
    }, SITE_SANDBOX);
    app.deploy();
    await expect.poll(app.loads, { timeout: 30_000 }).toBe(2);
  });

  test("text typed in it keeps the page, until it's gone", async ({ page }) => {
    const app = await openBeforeDeploy(page);
    const field = await frameOtherSite(page);
    await field.pressSequentially("half a question");
    app.deploy();
    await expect(page.getByText("There's a new version of Meatspace")).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(8000);
    expect(app.loads()).toBe(1);
    await field.fill("");
    await expect.poll(app.loads, { timeout: 30_000 }).toBe(2);
  });
});

test("the page reloads after a deploy with the workflow editor open, unless something in it isn't saved", async ({
  page,
}) => {
  const name = `deploy-${Date.now().toString(36)}`;
  const app = await openBeforeDeploy(page);
  await page.goto("/admin/workflows");
  await page.getByRole("button", { name: "New workflow" }).click();
  const dialog = page.getByRole("dialog", { name: "New workflow" });
  await dialog.getByRole("textbox", { name: "Name" }).fill(name);
  await dialog.getByRole("button", { name: "Create" }).click();
  const frame = page.frameLocator('iframe[title="Workflow editor"]');
  await expect(frame.locator(".react-flow__node").first()).toBeVisible({ timeout: 30_000 });
  const before = app.loads();
  app.deploy();
  await expect.poll(app.loads, { timeout: 30_000 }).toBe(before + 1);

  // Again, with a step added and not saved.
  await page.unrouteAll({ behavior: "wait" });
  const again = await openBeforeDeploy(page);
  await page.goto(`/admin/workflows/${name}`);
  await expect(frame.locator(".react-flow__node").first()).toBeVisible({ timeout: 30_000 });
  await frame.locator('[data-tour="add-prompt-button"]').click();
  await expect(page.getByText("Unsaved")).toBeVisible();
  const loads = again.loads();
  again.deploy();
  await expect(page.getByText("There's a new version of Meatspace")).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(8000);
  expect(again.loads()).toBe(loads);
});
