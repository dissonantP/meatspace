import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Browser, expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, projectsFixture, withHc } from "../playwright.config";
import { ownServer } from "./own-server";

// QA flows for tasks 142, 143, 144 and 154 beyond e2e/login.e2e.ts: what a user might do that the
// builder's flows don't (reload mid first run, a second browser, the back button after Log out,
// closing a login early, an agent asleep when its login expires). Each test has a server of its own.

test.use({ storageState: { cookies: [], origins: [] } });

let server: ReturnType<typeof ownServer>;
let port: number;
test.beforeEach(async () => {
  // Clear of login.e2e.ts's ports (+70…).
  port = Number(process.env.MEATSPACE_E2E_PORT ?? 8197) + 90 + test.info().parallelIndex;
  server = ownServer(port);
  await server.start();
});
test.afterEach(async ({ page }) => {
  await server.endTerminals(page);
  await server.stop();
});

const passwordField = (page: Page, name: string) => page.getByRole("textbox", { name, exact: true });
const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const composer = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const loginDialog = (page: Page) => page.getByRole("dialog", { name: "Log in to Claude Code" });
const loginCard = (page: Page) => chat(page).getByRole("alert").filter({ hasText: "Claude Code isn’t logged in" });

/** Logs in the way a shell on the host would: the fake `claude auth login`, given its code. */
const logInOutside = () =>
  execFileSync(join(tmpdir(), `meatspace-e2e-own-${port}`, "bin", "claude"), ["auth", "login"], { input: "code\n" });

/** Closes the login dialog with its Close button (Esc goes to the terminal). */
async function closeLogin(page: Page) {
  await loginDialog(page).getByRole("button", { name: "Close" }).click();
  await expect(loginDialog(page)).toBeHidden();
}

const setupLink = () => (server.setupLink() ?? "").replace(/^http:\/\/[^/]+/, server.base);

async function setPassword(page: Page, password = "first password") {
  await page.goto(setupLink());
  await passwordField(page, "New password").fill(password);
  await passwordField(page, "Confirm new password").fill(password);
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByRole("button", { name: "Start" })).toBeVisible();
}

/** First run through the API, logged in, Claude Code ready. */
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

async function newSpace(page: Page, name: string) {
  const res = await page.request.post(`${server.base}/api/spaces`, {
    data: { name, settings: { host: "fake", folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  return ((await res.json()) as { id: string }).id;
}

async function send(page: Page, text: string) {
  await composer(page).fill(text);
  await composer(page).press("Control+Enter");
}

const agentReply = (page: Page, text: string) => chat(page).locator(".ms-chat-agent").filter({ hasText: text });

async function freshBrowser(browser: Browser) {
  return (await browser.newContext({ storageState: { cookies: [], origins: [] } })).newPage();
}

test("144 qa: a wrong setup link, a reload mid first run, a second browser, the spaces folder picked and kept, the link used up", async ({
  page,
  browser,
}) => {
  server.trackTerminals(page);
  // A made-up token can't set the password.
  await page.goto(`${server.base}/?setup=nope`);
  await passwordField(page, "New password").fill("first password");
  await passwordField(page, "Confirm new password").fill("first password");
  await page.getByRole("button", { name: "Set password" }).click();
  await expect(page.getByRole("alert")).toContainText("setup link isn't valid");
  expect(
    ((await (await page.request.get(`${server.base}/api/setup`)).json()) as { passwordSet: boolean }).passwordSet,
  ).toBe(false);

  // Not found: Codex isn't on the fake PATH.
  await setPassword(page);
  await expect(page.locator(".ms-row", { hasText: "Codex" })).toContainText("not found");
  await expect(page.getByRole("button", { name: "Start" })).toBeDisabled();

  // Reloading keeps first run, logged in, past the password.
  await page.reload();
  await expect(page.getByRole("button", { name: "Start" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Set password" })).toHaveCount(0);

  // A second browser, with no link (or the used one), gets the login screen, not first run's password.
  const other = await freshBrowser(browser);
  await other.goto(setupLink());
  await expect(passwordField(other, "Password")).toBeVisible();
  await expect(other.getByRole("button", { name: "Set password" })).toHaveCount(0);
  expect((await other.request.post(`${server.base}/api/setup/finish`, { data: {} })).status()).toBe(401);
  const token = new URL(server.setupLink() ?? "").searchParams.get("setup");
  expect(
    (
      await other.request.post(`${server.base}/api/setup/password`, { data: { token, password: "long enough" } })
    ).status(),
  ).toBe(409);
  await other.context().close();

  // Start can't be forced while no CLI is ready.
  expect((await page.request.post(`${server.base}/api/setup/finish`, { data: {} })).status()).toBe(409);

  // Pick a spaces folder in the folder browser.
  const picked = join(projectsFixture, `qa-spaces-${port}`);
  mkdirSync(picked, { recursive: true });
  await page.getByRole("button", { name: "Browse…" }).click();
  const folders = page.getByRole("dialog", { name: "Pick a folder" });
  await folders.getByRole("button", { name: "Expand projects" }).click();
  await folders.getByRole("button", { name: `qa-spaces-${port}`, exact: true }).click();
  await folders.getByRole("button", { name: `Choose qa-spaces-${port}` }).click();
  await expect(folders).toBeHidden();
  await expect(page.getByRole("textbox", { name: "Spaces folder" })).toHaveValue(picked);

  server.logIn();
  // Detection runs again on a reload; Start becomes possible.
  await page.reload();
  await expect(page.getByRole("button", { name: "Start" })).toBeEnabled();
  await expect(page.getByRole("textbox", { name: "Spaces folder" })).toHaveValue(picked);
  await page.getByRole("button", { name: "Start" }).click();
  await expect(page).toHaveURL(/\/s\/home/);
  await expect(composer(page)).toBeFocused();
  expect(
    ((await (await page.request.get(`${server.base}/api/settings/spaces-root`)).json()) as { path: string }).path,
  ).toBe(picked);
  // Reload after Start: the App, not first run.
  await page.reload();
  await expect(composer(page)).toBeVisible();
  await expect(page.getByRole("button", { name: "Start" })).toHaveCount(0);
});

test("144 qa: closing first run's login dialog early ends its terminal and Claude Code stays not logged in", async ({
  page,
}) => {
  test.skip(!withHc, "the login terminal is in herdr-core");
  server.trackTerminals(page);
  await setPassword(page);
  const claude = page.locator(".ms-row", { hasText: "Claude Code" });
  await claude.getByRole("button", { name: "Log in" }).click();
  await expect(loginDialog(page).getByTestId("terminal-text")).toContainText("Paste code here", { timeout: 10_000 });
  await closeLogin(page);
  await expect.poll(() => server.terminalsEnded(page)).toBe(true);
  await expect(claude).toContainText("not logged in");
  await expect(page.getByRole("button", { name: "Start" })).toBeDisabled();
});

test("144 qa: a restart after the password but before Start: no new link, the login screen, then the rest of first run", async ({
  page,
}) => {
  await setPassword(page);
  await server.restart();
  expect(server.setupLink()).toBeUndefined();
  await page.context().clearCookies();
  await page.goto(server.base);
  await logIn(page, "first password");
  await expect(page.getByRole("button", { name: "Start" })).toBeDisabled();
});

test("142 qa: an empty password isn't sent; after Log out the back button doesn't show the App", async ({ page }) => {
  await setUp(page);
  await page.goto(`${server.base}/admin/account`);
  await page.goto(`${server.base}/s/home`);
  await expect(composer(page)).toBeVisible();
  await page.goto(`${server.base}/admin/account`);
  await page.getByText("Log out", { exact: true }).click();
  await expect(passwordField(page, "Password")).toBeVisible();
  await expect(passwordField(page, "Password")).toBeFocused();

  let sent = false;
  page.on("request", (r) => {
    if (r.url().endsWith("/api/login")) sent = true;
  });
  await page.getByRole("button", { name: "Log in" }).click();
  expect(sent).toBe(false);

  await page.goBack();
  await expect(passwordField(page, "Password")).toBeVisible();
  await expect(composer(page)).toHaveCount(0);
  expect((await page.request.get(`${server.base}/api/spaces`)).status()).toBe(401);

  // Enter submits; the right password returns to where the back button left you.
  await passwordField(page, "Password").fill("first password");
  await passwordField(page, "Password").press("Enter");
  await expect(composer(page)).toBeVisible();
  await expect(page).toHaveURL(/\/s\/home/);
});

test("143 qa: a mismatched confirm changes nothing; the new password survives a restart", async ({ page }) => {
  await setUp(page);
  await page.goto(`${server.base}/admin/account`);
  await passwordField(page, "Current password").fill("first password");
  await passwordField(page, "New password").fill("second password");
  await passwordField(page, "Confirm new password").fill("secnod");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(passwordField(page, "Confirm new password")).toHaveAttribute("aria-invalid", "true");
  await expect(page.getByText("The passwords don’t match")).toBeVisible();
  expect((await page.request.post(`${server.base}/api/login`, { data: { password: "first password" } })).ok()).toBe(
    true,
  );

  await passwordField(page, "Confirm new password").fill("second password");
  await page.getByRole("button", { name: "Change password" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();

  await server.restart();
  // This browser's session, signed with the new secret, is still good after a restart.
  expect((await page.request.get(`${server.base}/api/health`)).ok()).toBe(true);
  await page.context().clearCookies();
  await page.goto(`${server.base}/admin/account`);
  await logIn(page, "first password");
  await expect(passwordField(page, "Password")).toHaveAttribute("aria-invalid", "true");
  await page.waitForTimeout(1100);
  await passwordField(page, "Password").fill("");
  await logIn(page, "second password");
  await expect(page.getByRole("heading", { name: "Account" })).toBeVisible();
});

test("154 qa: two spaces blocked at once, one asleep; closing the login early keeps them blocked; one login sends both", async ({
  page,
}) => {
  test.skip(!withHc, "the login terminal is in herdr-core");
  // Two agents, two logins and a fixed wait: past 30 seconds on a busy machine.
  test.slow();
  server.trackTerminals(page);
  await setUp(page);
  const a = await newSpace(page, "Alpha");
  const b = await newSpace(page, "Beta");
  for (const id of [a, b]) {
    await page.goto(`${server.base}/s/${id}`);
    await send(page, `hi ${id}`);
    await expect(agentReply(page, `hi ${id}`)).toHaveCount(1, { timeout: 15_000 });
  }
  // Beta's agent goes to sleep before its login expires.
  const beta = (await (await page.request.get(`${server.base}/api/spaces/${b}`)).json()) as { agentId?: string };
  expect(beta.agentId).toBeTruthy();
  expect((await page.request.post(`${server.base}/api/agents/sessions/${beta.agentId}/sleep`)).ok()).toBe(true);

  server.logOut();
  for (const id of [a, b]) {
    await page.goto(`${server.base}/s/${id}`);
    await send(page, `after ${id}`);
    await expect(loginCard(page)).toBeVisible({ timeout: 15_000 });
    // Its state is blocked.
    await expect(page.getByRole("heading", { level: 1 }).getByRole("img", { name: "blocked" })).toBeVisible();
  }

  // A reload keeps it blocked, with Log in.
  await page.reload();
  await expect(loginCard(page)).toBeVisible({ timeout: 15_000 });

  // Closing the login early: its terminal ends and the space is still blocked.
  await loginCard(page).getByRole("button", { name: "Log in" }).click();
  await expect(loginDialog(page).getByTestId("terminal-text")).toContainText("Paste code here", { timeout: 10_000 });
  await closeLogin(page);
  await expect.poll(() => server.terminalsEnded(page)).toBe(true);
  await page.waitForTimeout(4000);
  await expect(loginCard(page)).toBeVisible();

  // A real login from Beta's card.
  await loginCard(page).getByRole("button", { name: "Log in" }).click();
  await expect(loginDialog(page).getByTestId("terminal-text")).toContainText("Paste code here", { timeout: 10_000 });
  await loginDialog(page).getByTestId("terminal").click();
  await page.keyboard.type("code\n");
  await expect(loginDialog(page)).toBeHidden({ timeout: 10_000 });
  await expect(loginCard(page)).toBeHidden({ timeout: 15_000 });
  await expect(agentReply(page, `after ${b}`)).toHaveCount(1, { timeout: 15_000 });
  // Alpha, on the same host, went on too.
  await page.goto(`${server.base}/s/${a}`);
  await expect(agentReply(page, `after ${a}`)).toHaveCount(1, { timeout: 15_000 });
  await expect(loginCard(page)).toHaveCount(0);
});

test("154 qa: a login done outside Meatspace is noticed by the periodic check and the waiting message goes", async ({
  page,
}) => {
  await setUp(page);
  const id = await newSpace(page, "Gamma");
  await page.goto(`${server.base}/s/${id}`);
  await send(page, "one");
  await expect(agentReply(page, "one")).toHaveCount(1, { timeout: 15_000 });
  server.logOut();
  await send(page, "two");
  await expect(loginCard(page)).toBeVisible({ timeout: 15_000 });
  // Logged in some other way (a shell on the host).
  logInOutside();
  await expect(loginCard(page)).toBeHidden({ timeout: 15_000 });
  await expect(agentReply(page, "two")).toHaveCount(1, { timeout: 15_000 });
});

test("154 qa: a server restart while blocked: still blocked with Log in, and the waiting message goes after the login", async ({
  page,
}) => {
  test.skip(!withHc, "the login terminal is in herdr-core");
  server.trackTerminals(page);
  await setUp(page);
  const id = await newSpace(page, "Delta");
  await page.goto(`${server.base}/s/${id}`);
  await send(page, "one");
  await expect(agentReply(page, "one")).toHaveCount(1, { timeout: 15_000 });
  server.logOut();
  await send(page, "two");
  await expect(loginCard(page)).toBeVisible({ timeout: 15_000 });
  await send(page, "three");
  await expect(chat(page).getByRole("button", { name: /Queued/ })).toBeVisible();

  await server.restart();
  // Blocked as soon as it's back, not only after a periodic check.
  const space = (await (await page.request.get(`${server.base}/api/spaces/${id}`)).json()) as { state: string };
  expect(space.state).toBe("blocked");
  await page.reload();
  await expect(loginCard(page)).toBeVisible({ timeout: 15_000 });
  await expect(chat(page).getByText("two", { exact: true })).toBeVisible();
  await loginCard(page).getByRole("button", { name: "Log in" }).click();
  await expect(loginDialog(page).getByTestId("terminal-text")).toContainText("Paste code here", { timeout: 10_000 });
  await loginDialog(page).getByTestId("terminal").click();
  await page.keyboard.type("code\n");
  await expect(loginDialog(page)).toBeHidden({ timeout: 10_000 });
  await expect(agentReply(page, "three")).toHaveCount(1, { timeout: 15_000 });
  await expect(agentReply(page, "two")).toHaveCount(1, { timeout: 15_000 });
  // And they're kept, once each.
  await page.reload();
  await expect(agentReply(page, "two")).toHaveCount(1, { timeout: 15_000 });
  await expect(agentReply(page, "three")).toHaveCount(1);
});
