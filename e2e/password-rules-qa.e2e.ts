import { PASSWORD_TOO_SHORT } from "@meatspace/shared";
import { expect, type Page, test } from "@playwright/test";
import { ownServer } from "./own-server";

// QA flows for task 169 (at least 8 characters, counted as characters, not UTF-16 units) beyond
// e2e/login.e2e.ts: exactly 8, emoji, fixing a short one, the API refusing short ones, a restart.
// Each test has a server of its own, in first run.

test.use({ storageState: { cookies: [], origins: [] } });

let server: ReturnType<typeof ownServer>;
test.beforeEach(async () => {
  // Servers of their own and viewports set where they matter, so one project is enough.
  test.skip(test.info().project.name !== "laptop", "sets its own desktop and phone viewports");
  // Clear of login.e2e.ts's (+70…) and login-qa.e2e.ts's (+90…) ports.
  server = ownServer(Number(process.env.MEATSPACE_E2E_PORT ?? 8197) + 110 + test.info().parallelIndex);
  await server.start();
});
test.afterEach(async () => {
  await server?.stop();
});

const passwordField = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
/** Four emoji: 8 UTF-16 units, but only 4 characters. */
const FOUR_EMOJI = "😀🔥🙂🎉";
/** Exactly 8 characters, 12 UTF-16 units. */
const EIGHT_MIXED = "pä😀ss🔥w0";
const setupToken = () => new URL(server.setupLink() ?? "").searchParams.get("setup");
const passwordSet = async (page: Page) =>
  ((await (await page.request.get(`${server.base}/api/setup`)).json()) as { passwordSet: boolean }).passwordSet;
const canLogIn = async (page: Page, password: string) =>
  (await page.request.post(`${server.base}/api/login`, { data: { password } })).ok();

async function fillNew(page: Page, password: string, confirm = password) {
  await passwordField(page, "New password").fill(password);
  await passwordField(page, "Confirm new password").fill(confirm);
}

/** The form refused `password` as too short, under New password, and the setup link still works. */
async function expectTooShort(page: Page, submit: string) {
  await page.getByRole("button", { name: submit }).click();
  await expect(passwordField(page, "New password")).toHaveAttribute("aria-invalid", "true");
  await expect(passwordField(page, "New password")).toHaveAccessibleDescription("At least 8 characters");
}

test("169 qa: first run refuses 7 characters and 4 emoji inline, clears the error on typing, takes exactly 8", async ({
  page,
}, info) => {
  await page.goto((server.setupLink() ?? "").replace(/^http:\/\/[^/]+/, server.base));
  await fillNew(page, "1234567");
  await expectTooShort(page, "Set password");
  // Not the mismatch: Confirm isn't marked.
  await expect(passwordField(page, "Confirm new password")).not.toHaveAttribute("aria-invalid", "true");
  await page.screenshot({ path: info.outputPath("first-run-too-short.png") });
  // Typing clears it.
  await passwordField(page, "New password").press("8");
  await expect(passwordField(page, "New password")).not.toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("At least 8 characters")).toHaveCount(0);

  await fillNew(page, FOUR_EMOJI);
  await expectTooShort(page, "Set password");
  // Too short and mismatched: the length is what's said.
  await fillNew(page, "abc", "abd");
  await expectTooShort(page, "Set password");
  expect(await passwordSet(page)).toBe(false);

  await fillNew(page, EIGHT_MIXED);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByRole("button", { name: "Start" })).toBeVisible();
  expect(await passwordSet(page)).toBe(true);

  // Kept across a restart.
  await server.restart();
  await page.context().clearCookies();
  expect(await canLogIn(page, EIGHT_MIXED)).toBe(true);
});

test("169 qa: the API refuses passwords under 8 characters, for first run and for a change", async ({ page }) => {
  const setup = (password: unknown, token = setupToken()) =>
    page.request.post(`${server.base}/api/setup/password`, { data: { token, password } });
  for (const short of ["", "1234567", FOUR_EMOJI, "       "]) {
    const res = await setup(short);
    expect(res.status(), short).toBe(400);
    expect(await res.json()).toEqual({ error: PASSWORD_TOO_SHORT });
  }
  // Not a string at all: the general message.
  expect(await (await setup(12345678)).json()).toEqual({ error: "expected { token, password }" });
  expect(await passwordSet(page)).toBe(false);
  expect((await setup("12345678")).ok()).toBe(true);
  server.logIn();
  expect((await page.request.post(`${server.base}/api/setup/finish`, { data: {} })).ok()).toBe(true);

  const change = (password: string, current = "12345678") =>
    page.request.post(`${server.base}/api/account/password`, { data: { current, password } });
  for (const short of ["", "abcdefg", FOUR_EMOJI]) {
    const res = await change(short);
    expect(res.status(), short).toBe(400);
    expect(await res.json()).toEqual({ error: PASSWORD_TOO_SHORT });
  }
  // Still logged in, the old one still works, and a long enough one is taken.
  expect((await page.request.get(`${server.base}/api/health`)).ok()).toBe(true);
  expect(await canLogIn(page, "12345678")).toBe(true);
  expect((await change("😀😀😀😀😀😀😀😀")).ok()).toBe(true);
  expect(await canLogIn(page, "12345678")).toBe(false);
  expect(await canLogIn(page, "😀😀😀😀😀😀😀😀")).toBe(true);
});

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`169 qa: Admin › Account refuses a short new password inline and keeps the old one; exactly 8 emoji are saved (${viewport.width})`, async ({
    page,
  }, info) => {
    await page.setViewportSize(viewport);
    server.logIn();
    expect(
      (
        await page.request.post(`${server.base}/api/setup/password`, {
          data: { token: setupToken(), password: "first password" },
        })
      ).ok(),
    ).toBe(true);
    expect((await page.request.post(`${server.base}/api/setup/finish`, { data: {} })).ok()).toBe(true);
    await page.goto(`${server.base}/admin/account`);

    await passwordField(page, "Current password").fill("first password");
    await fillNew(page, "seven77");
    await expectTooShort(page, "Change password");
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`account-too-short-${viewport.width}.png`), fullPage: true });
    // The field error stays inside the viewport.
    const error = page.getByText("At least 8 characters");
    const box = await error.boundingBox();
    expect(box && box.x >= 0 && box.x + box.width <= viewport.width).toBe(true);

    await fillNew(page, FOUR_EMOJI);
    await expectTooShort(page, "Change password");
    expect(await canLogIn(page, "first password")).toBe(true);

    await fillNew(page, "🦀🦀🦀🦀🦀🦀🦀🦀");
    await page.getByRole("button", { name: "Change password" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
    await page.screenshot({ path: info.outputPath(`account-saved-${viewport.width}.png`), fullPage: true });

    // Kept across a restart: the old one is refused, the new one logs in through the page.
    await server.restart();
    await page.context().clearCookies();
    expect(await canLogIn(page, "first password")).toBe(false);
    await page.goto(`${server.base}/admin/account`);
    await passwordField(page, "Password").fill("🦀🦀🦀🦀🦀🦀🦀🦀");
    await page.getByRole("button", { name: "Log in" }).click();
    await expect(page.getByRole("heading", { name: "Account" })).toBeVisible();
  });
}
