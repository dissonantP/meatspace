import { expect, type Locator, type Page, test } from "@playwright/test";

async function openStates(page: Page) {
  await page.goto("/debug");
  await page.getByRole("button", { name: "Components", exact: true }).click();
  return page.locator(".ms.cp");
}

const color = (root: Locator, token: string) =>
  root.evaluate((el, t) => {
    const probe = el.appendChild(document.createElement("i"));
    probe.style.color = `var(${t})`;
    const c = getComputedStyle(probe).color;
    probe.remove();
    return c;
  }, token);

const colorOf = (el: Locator) => el.evaluate((e) => getComputedStyle(e).color);

test("Components shows the empty, loading and error patterns, and their actions call their handlers", async ({
  page,
}, info) => {
  const root = await openStates(page);
  const states = root.locator(".ms-state");
  await states.first().scrollIntoViewIfNeeded();

  // Empty: a label alone, and a label with its one action.
  const bare = states.filter({ hasText: "No subspaces" });
  await expect(bare).toBeVisible();
  await expect(bare.getByRole("button")).toHaveCount(0);
  const site = states.filter({ hasText: "No site" });
  await expect(site).toBeVisible();
  await expect(site.locator("svg")).toBeVisible();
  const create = site.getByRole("button", { name: "Create site" });
  await expect(create).toBeVisible();
  expect(await colorOf(site)).toBe(await color(root, "--muted"));

  // Loading.
  await expect(root.getByRole("status").filter({ hasText: "Loading" })).toBeVisible();

  // Error: the server's message, with Retry only where the screen passes a handler.
  const alerts = states.and(root.getByRole("alert"));
  await expect(alerts).toHaveCount(2);
  const retryable = alerts.filter({ hasText: "ENOENT: no such file or directory" });
  await expect(retryable).toBeVisible();
  const retry = retryable.getByRole("button", { name: "Retry" });
  await expect(retry).toBeVisible();
  const fatal = alerts.filter({ hasText: "Space not found" });
  await expect(fatal.getByRole("button")).toHaveCount(0);
  expect(await colorOf(retryable)).toBe(await color(root, "--danger"));

  // The handlers run.
  const clicks = root.getByTestId("state-clicks");
  await expect(clicks).toHaveText("no clicks");
  await retry.click();
  await expect(clicks).toHaveText("Retry ×1");
  await retry.click();
  await create.click();
  await expect(clicks).toHaveText("Retry ×2, Create site ×1");
  // Keyboard works too.
  await retry.focus();
  await page.keyboard.press("Enter");
  await expect(clicks).toHaveText("Retry ×3, Create site ×1");

  // Nothing clips: every state's content stays inside its row and the page doesn't scroll sideways.
  for (const s of await states.all()) {
    expect(await s.evaluate((el) => el.scrollWidth <= el.clientWidth), await s.textContent()).toBe(true);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await retryable.screenshot({ path: info.outputPath("error.png") });
  await page.screenshot({ path: info.outputPath("states.png"), fullPage: true });
});
