import { expect, type Page, test } from "@playwright/test";
import { crashHost, FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

async function newSpace(page: Page, name: string, host = FAKE_HOST) {
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { host, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
const prompt = async (page: Page, id: string, text: string) =>
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
const toast = (page: Page, name: string) => page.locator(".ms-toast", { hasText: name });

test("news in a space you aren't looking at pops up; a click opens that space", async ({ page }, info) => {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const names = { here: `Here ${stamp}`, done: `Done ${stamp}`, stuck: `Stuck ${stamp}`, down: `Down ${stamp}` };
  const here = await newSpace(page, names.here);
  const done = await newSpace(page, names.done);
  const stuck = await newSpace(page, names.stuck);
  const down = await newSpace(page, names.down, crashHost(info.project.name));

  await page.goto(`/s/${here}`);
  await expect(page.getByRole("heading", { name: names.here })).toBeVisible();
  // News from before the page loaded is no pop-up. Other files' spaces may have news by now, so only these.
  for (const name of Object.values(names)) await expect(toast(page, name)).toHaveCount(0);

  await prompt(page, done, "hello");
  await prompt(page, stuck, "tool");
  await prompt(page, down, "crash");
  await expect(toast(page, names.done)).toContainText("has new updates");
  await expect(toast(page, names.stuck)).toContainText("is blocked");
  await expect(toast(page, names.down)).toContainText("crashed");
  await page.screenshot({ path: info.outputPath("toasts.png") });

  // A dismissed one goes; a click opens the space's chat and takes its pop-up away.
  await page.getByRole("button", { name: `Dismiss ${names.down}` }).click();
  await expect(toast(page, names.down)).toHaveCount(0);
  await toast(page, names.done).locator(".ms-toast-open").click();
  await expect(page.getByRole("heading", { name: names.done })).toBeVisible();
  await expect(page).toHaveURL(new RegExp(done));
  await expect(toast(page, names.done)).toHaveCount(0);
  // Its news came and went while it showed: no pop-up for the space you look at.
  await prompt(page, done, "hello");
  await page.waitForTimeout(4000);
  await expect(toast(page, names.done)).toHaveCount(0);
});

test("pop-ups sit under the top bar at the right, clear of the composer, and go while the phone's keyboard is up", async ({
  page,
}, info) => {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const here = await newSpace(page, `Here ${stamp}`);
  const other = await newSpace(page, `Other ${stamp}`);
  await page.goto(`/s/${here}`);
  await expect(page.getByRole("heading", { name: `Here ${stamp}` })).toBeVisible();
  await prompt(page, other, "hello");
  const pop = toast(page, `Other ${stamp}`);
  await expect(pop).toBeVisible();

  const at = await pop.boundingBox();
  const bar = await page.locator(".ms-topbar").boundingBox();
  const composer = await page.getByRole("textbox", { name: "Message" }).boundingBox();
  const width = page.viewportSize()?.width ?? 0;
  if (!at || !bar || !composer) throw new Error("missing box");
  expect(at.y).toBeGreaterThanOrEqual(bar.y + bar.height);
  expect(at.y + at.height).toBeLessThanOrEqual(composer.y);
  expect(width - (at.x + at.width)).toBeLessThan(16);
  await page.screenshot({ path: info.outputPath("toast-position.png") });

  if (info.project.name === "phone") {
    // The keyboard only counts as up with a text field focused.
    await page.getByRole("textbox", { name: "Message" }).focus();
    await page.setViewportSize({ width: 375, height: 300 });
    await expect(pop).toBeHidden();
    await page.screenshot({ path: info.outputPath("toast-keyboard.png") });
  }
});
