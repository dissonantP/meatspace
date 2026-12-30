import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { saveClientConfig } from "../server/src/client/config";
import { run } from "../server/src/client/run";
import { fakeBox } from "../server/src/machines/testing/box";

// Made-up logins in the run's own Claude folder: the real ones are never touched.
const claude = join(tmpdir(), `meatspace-e2e-${process.env.MEATSPACE_E2E_PORT ?? 8197}`, "claude");
const store = join(claude, ".meatspace-logins");
const login = (who: string) => ({
  claudeAiOauth: {
    accessToken: `a-${who}`,
    refreshToken: `r-${who}`,
    expiresAt: Date.now() + 8 * 3600_000,
    scopes: ["user:inference", "user:profile"],
    subscriptionType: "max",
  },
  oauthAccount: { accountUuid: who, organizationUuid: `org-${who}`, emailAddress: `${who}@example.com` },
});
const write = (file: string, value: object) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });

// One at a time: every width's tests have the same server, and so its Claude login and hosts.
test.skip(({ viewport }) => viewport?.width !== 1440, "one width");
/** The page as it is on a laptop and a phone. */
const shoot = async (page: Page, name: string, fullPage = true) => {
  const usual = page.viewportSize();
  await page.screenshot({ path: `artifacts/485/laptop-${name}.png`, fullPage });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: `artifacts/485/phone-${name}.png`, fullPage });
  if (usual) await page.setViewportSize(usual);
};

test.beforeEach(() => {
  rmSync(store, { recursive: true, force: true });
  mkdirSync(store, { recursive: true, mode: 0o700 });
  const { claudeAiOauth, oauthAccount } = login("personal");
  write(join(claude, ".credentials.json"), { claudeAiOauth });
  write(join(claude, ".claude.json"), { oauthAccount });
  const other = login("work");
  const id = createHash("sha256").update("work org-work").digest("hex").slice(0, 32);
  Object.assign(other.oauthAccount, { organizationName: "Example Design Studio Holdings" });
  Object.assign(other.claudeAiOauth, { refreshTokenExpiresAt: Date.now() - 1000 });
  write(join(store, `${id}.json`), other);
});

test("switches to another saved Claude account", async ({ page }) => {
  await page.goto("/admin/agent-clis");
  const panel = page.getByRole("region", { name: "Claude accounts" });
  await expect(panel.getByText("work@example.com")).toBeVisible();
  await shoot(page, "alone");

  await panel.getByRole("button", { name: "Switch" }).click();
  await expect(panel.locator(".ms-row", { hasText: "work@" }).getByRole("img", { name: "In use" })).toBeVisible();
  const now = JSON.parse(readFileSync(join(claude, ".claude.json"), "utf8"));
  expect(now.oauthAccount.emailAddress).toBe("work@example.com");
});

test("a switch takes the other machines along, but for one kept on its own account", async ({ page }) => {
  test.setTimeout(90_000);
  const usual = process.env.MEATSPACE_CLAUDE_DIR;
  const [off, box] = [fakeBox(), fakeBox()];
  // The client runs in this process, so this is where it finds "its" login.
  const there = join(box.home, ".claude");
  process.env.MEATSPACE_CLAUDE_DIR = there;
  mkdirSync(there);
  const own = login("studio");
  write(join(there, ".credentials.json"), { claudeAiOauth: own.claudeAiOauth });
  write(join(there, ".claude.json"), { oauthAccount: own.oauthAccount });
  const tokens = () => JSON.parse(readFileSync(join(there, ".credentials.json"), "utf8")).claudeAiOauth;

  const stop = new AbortController();
  const start = (dir: string, claudeAccounts: boolean) => {
    saveClientConfig(dir, { folders: [box.home], terminals: false, claudeAccounts });
    return run(dir, { log: () => undefined, signal: stop.signal });
  };
  const running = [start(off.dir, false), start(box.dir, true)];
  const hosts = { "build-server": off.prefix, "devbox-1": box.prefix, "old-laptop": ["false"] };
  try {
    for (const [name, prefix] of Object.entries(hosts))
      expect((await page.request.put(`/api/hosts/${name}`, { data: { client: true, prefix } })).ok()).toBe(true);
    await expect.poll(() => tokens().accessToken, { timeout: 30_000 }).toBe("a-personal");
    expect(tokens().refreshToken).toBeUndefined();

    await page.goto("/admin/agent-clis");
    const panel = page.getByRole("region", { name: "Claude accounts" });
    await expect(panel.getByText("1 of 3 on this account")).toBeVisible();
    await expect(panel.locator(".ms-row", { hasText: "build-server" })).toContainText("Needs turning on there");
    await panel.getByRole("button", { name: "Switch" }).click();
    await expect(panel.locator(".ms-row", { hasText: "work@" }).getByRole("img", { name: "In use" })).toBeVisible();
    expect(tokens().accessToken).toBe("a-work");
    await shoot(page, "panel");

    await panel.getByRole("button", { name: /Other machines/ }).click();
    const dialog = page.getByRole("dialog", { name: "Other machines" });
    await shoot(page, "machines", false);
    await dialog.getByRole("switch", { name: "devbox-1" }).click();
    await expect.poll(() => tokens().refreshToken).toBe("r-studio");
    await dialog.getByRole("button", { name: "Close" }).click();
    // A machine's own accounts are under it, closed until opened.
    await panel.getByRole("button", { name: "Expand devbox-1" }).click();
    await expect(panel.getByText("studio@example.com")).toBeVisible();
    await shoot(page, "own");
  } finally {
    for (const name of Object.keys(hosts)) await page.request.delete(`/api/hosts/${name}`);
    stop.abort();
    await Promise.all(running);
    if (usual === undefined) delete process.env.MEATSPACE_CLAUDE_DIR;
    else process.env.MEATSPACE_CLAUDE_DIR = usual;
  }
});
