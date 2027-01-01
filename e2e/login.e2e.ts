import { mkdtempSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, projectsFixture, withHc } from "../playwright.config";
import { ownServer } from "./own-server";

// Tasks 142 (login screen), 143 (Admin › Account), 144 (first run) and 154 (expired agent logins),
// each on a server of its own (e2e/own-server.ts): first run needs a fresh one, and changing the
// password or logging out would get in the way of the shared one's other tests.

test.use({ storageState: { cookies: [], origins: [] } });

let server: ReturnType<typeof ownServer>;
test.beforeEach(async () => {
  server = ownServer(Number(process.env.MEATSPACE_E2E_PORT ?? 8197) + 70 + test.info().parallelIndex);
  await server.start();
});
test.beforeEach(({ page }) => {
  server.trackTerminals(page);
});
test.afterEach(async ({ page }) => {
  await server.endTerminals(page);
  await server.stop();
});

const passwordField = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const composer = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });

/** Answers the fake login's prompt for a code in its terminal, which then exits and closes its dialog. */
async function finishLogin(page: Page) {
  const dialog = page.getByRole("dialog", { name: "Log in to Claude Code" });
  await expect(dialog.getByTestId("terminal-text")).toContainText("Paste code here", { timeout: 10_000 });
  await dialog.getByTestId("terminal").click();
  await page.keyboard.type("code\n");
  await expect(dialog).toBeHidden({ timeout: 10_000 });
}

/** First run through the API: the password from the setup link, then Start; `page` ends up logged in. */
async function setUp(page: Page, password = "first password") {
  server.logIn();
  const token = new URL(server.setupLink() ?? "").searchParams.get("setup");
  expect((await page.request.post(`${server.base}/api/setup/password`, { data: { token, password } })).ok()).toBe(true);
  expect((await page.request.post(`${server.base}/api/setup/finish`, { data: {} })).ok()).toBe(true);
}

async function logIn(page: Page, password: string) {
  await passwordField(page, "Password").fill(password);
  await page.getByRole("button", { name: "Log in" }).click();
}

test("144 first run: the password, a CLI logged in from its Log in, the spaces folder, then Start lands in Home's chat; after a restart, the login screen", async ({
  page,
}, info) => {
  test.skip(!withHc, "the login terminal is in herdr-core");
  await page.goto(server.base);
  await expect(page.getByRole("alert")).toHaveText("Open the setup link from the server’s log.");

  const link = server.setupLink() ?? "";
  await page.goto(link.replace(/^http:\/\/[^/]+/, server.base));
  // 169: under 8 characters says so under the field and isn't saved.
  await passwordField(page, "New password").fill("short");
  await passwordField(page, "Confirm new password").fill("short");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(passwordField(page, "New password")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("At least 8 characters")).toBeVisible();
  await page.screenshot({ path: info.outputPath("0-too-short.png") });
  expect(
    ((await (await page.request.get(`${server.base}/api/setup`)).json()) as { passwordSet: boolean }).passwordSet,
  ).toBe(false);
  await passwordField(page, "New password").fill("first password");
  await passwordField(page, "Confirm new password").fill("frist password");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(passwordField(page, "Confirm new password")).toHaveAttribute("aria-invalid", "true");
  await page.screenshot({ path: info.outputPath("1-password.png") });
  await passwordField(page, "Confirm new password").fill("first password");
  await page.getByRole("button", { name: "Set password" }).click();

  // Claude Code is installed but not logged in, so Start waits.
  const claude = page.locator(".ms-row", { hasText: "Claude Code" });
  await expect(claude).toContainText("Not logged in");
  await expect(page.getByRole("button", { name: "Start" })).toBeDisabled();
  await expect(page.getByRole("textbox", { name: "Spaces folder" })).not.toHaveValue("");
  await page.screenshot({ path: info.outputPath("2-setup.png") });
  await claude.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByTestId("terminal-text")).toContainText("Paste code here", { timeout: 10_000 });
  await page.screenshot({ path: info.outputPath("3-login-terminal.png") });
  // The login exits, which closes its dialog, and Claude Code is ready.
  await finishLogin(page);
  await expect(claude.getByRole("img", { name: "Ready" })).toBeVisible();

  // The path is typed, saved once the field is left; only Browse opens the folder browser.
  const spacesFolder = page.getByRole("textbox", { name: "Spaces folder" });
  const browser = page.getByRole("dialog", { name: /folder/i });
  await spacesFolder.click();
  await expect(browser).toHaveCount(0);
  const typed = mkdtempSync(join(projectsFixture, "typed-spaces-"));
  await spacesFolder.fill(typed);
  await spacesFolder.press("Tab");
  await expect
    .poll(
      async () =>
        ((await (await page.request.get(`${server.base}/api/settings/spaces-root`)).json()) as { path: string }).path,
    )
    .toBe(typed);
  await page.getByRole("button", { name: "Browse…" }).click();
  await expect(browser).toBeVisible();
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "Start" }).click();
  await expect(page).toHaveURL(/\/s\/home/);
  await expect(composer(page)).toBeFocused();

  await server.restart();
  expect(server.setupLink()).toBeUndefined();
  await page.context().clearCookies();
  await page.goto(server.base);
  await expect(passwordField(page, "Password")).toBeVisible();
  await expect(page.getByRole("button", { name: "Set password" })).toHaveCount(0);
});

test("142 login: a wrong password marks the field, the right one goes back where you were; centred, the field in view", async ({
  page,
}, info) => {
  await setUp(page);
  await page.goto(`${server.base}/admin/agent-clis`);
  await page.context().clearCookies();
  await page.reload();
  await logIn(page, "wrong");
  await expect(passwordField(page, "Password")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByRole("alert")).toHaveText("Wrong password");
  await page.screenshot({ path: info.outputPath("wrong.png") });
  const field = await passwordField(page, "Password").boundingBox();
  const viewport = page.viewportSize();
  if (!field || !viewport) throw new Error("no layout");
  // Centred across, and in the top half, above where a phone's keyboard comes up.
  expect(Math.abs(field.x + field.width / 2 - viewport.width / 2)).toBeLessThan(2);
  expect(field.y + field.height).toBeLessThan(viewport.height / 2);
  await passwordField(page, "Password").fill("");
  await logIn(page, "first password");
  await expect(page.getByRole("heading", { name: "Agent CLIs" })).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/agent-clis$/);
});

test("143 account: a wrong current password is refused; a change ends other sessions and the old password; Log out", async ({
  page,
  browser,
}, info) => {
  await setUp(page);
  const other = await browser.newContext({ storageState: await page.context().storageState() });
  expect((await other.request.get(`${server.base}/api/health`)).ok()).toBe(true);

  await page.goto(`${server.base}/admin/general`);
  await passwordField(page, "Current password").fill("nope");
  await passwordField(page, "New password").fill("second password");
  await passwordField(page, "Confirm new password").fill("second password");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("alert")).toHaveText("Wrong current password");
  await expect(passwordField(page, "Current password")).toHaveAttribute("aria-invalid", "true");
  await page.screenshot({ path: info.outputPath("1-wrong.png"), fullPage: true });

  await passwordField(page, "Current password").fill("first password");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  await expect(passwordField(page, "Current password")).toHaveValue("");
  // This browser stays logged in; the other one doesn't, and only the new password works.
  expect((await page.request.get(`${server.base}/api/health`)).ok()).toBe(true);
  expect((await other.request.get(`${server.base}/api/health`)).status()).toBe(401);
  await other.close();
  expect((await page.request.post(`${server.base}/api/login`, { data: { password: "first password" } })).status()).toBe(
    401,
  );

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(passwordField(page, "Password")).toBeVisible();
  await logIn(page, "second password");
  await expect(page.getByRole("heading", { name: "General" })).toBeVisible();
});

test("154 expired login: the space is blocked with Log in; after the login its message and the queued one are sent", async ({
  page,
}, info) => {
  test.skip(!withHc, "the login terminal is in herdr-core");
  await setUp(page);
  const res = await page.request.post(`${server.base}/api/spaces`, {
    data: { name: "Builder", settings: { host: "fake", folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  const { id } = (await res.json()) as { id: string };
  await page.goto(`${server.base}/s/${id}`);
  await composer(page).fill("hello");
  // A phone's Enter adds a line, so it's sent with the button.
  await chat(page).getByRole("button", { name: "Send", exact: true }).click();
  // The agent's reply: its session is up before the login goes.
  await expect(chat(page).locator(".ms-chat-agent").filter({ hasText: "hello" })).toHaveCount(1, { timeout: 15_000 });

  server.logOut();
  await composer(page).fill("first try");
  await chat(page).getByRole("button", { name: "Send", exact: true }).click();
  const card = chat(page).getByRole("alert").filter({ hasText: "Claude Code isn’t logged in" });
  await expect(card).toBeVisible({ timeout: 15_000 });
  await composer(page).fill("then this");
  await chat(page).getByRole("button", { name: "Send", exact: true }).click();
  // It waits, dimmed, and hasn't failed.
  await expect(chat(page).locator(".ms-chat-pending[aria-busy=true]").filter({ hasText: "then this" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("1-blocked.png") });

  await card.getByRole("button", { name: "Log in" }).click();
  await finishLogin(page);
  await expect(card).toBeHidden({ timeout: 15_000 });
  // The agent (which echoes) answers both.
  const replies = chat(page).locator(".ms-chat-agent");
  await expect(replies.filter({ hasText: "then this" })).toHaveCount(1, { timeout: 15_000 });
  await expect(replies.filter({ hasText: "first try" })).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("2-sent.png") });
});

test("564 a space's first message while logged out shows Log in, and is sent after the login", async ({
  page,
}, info) => {
  await setUp(page);
  const res = await page.request.post(`${server.base}/api/spaces`, {
    data: { name: "Builder", settings: { host: "fake", folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  const { id } = (await res.json()) as { id: string };
  server.logOut();
  await page.goto(`${server.base}/s/${id}`);
  await composer(page).fill("first words");
  await chat(page).getByRole("button", { name: "Send", exact: true }).click();
  const card = chat(page).getByRole("alert").filter({ hasText: "Claude Code isn’t logged in" });
  await expect(card).toBeVisible({ timeout: 15_000 });
  // It waits in the queue.
  await chat(page)
    .getByRole("button", { name: /Queued/ })
    .click();
  await expect(chat(page).getByText("first words")).toBeVisible();
  await expect(page.getByText("wasn’t sent")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("blocked.png") });

  // Logged in outside Meatspace, which the next check of the agent CLIs sees.
  server.logIn();
  expect((await page.request.get(`${server.base}/api/agent-clis?host=fake`)).ok()).toBe(true);
  await expect(card).toBeHidden({ timeout: 15_000 });
  await expect(chat(page).locator(".ms-chat-agent").filter({ hasText: "first words" })).toHaveCount(1, {
    timeout: 15_000,
  });
  await page.screenshot({ path: info.outputPath("sent.png") });
});
