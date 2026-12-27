import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";

// Made-up logins in the run's own Claude folder: the real ones are never touched.
const claude = join(tmpdir(), `meatspace-e2e-${process.env.MEATSPACE_E2E_PORT ?? 8197}`, "claude");
const store = join(claude, ".meatspace-logins");
const login = (who: string) => ({
  claudeAiOauth: { accessToken: `a-${who}`, refreshToken: `r-${who}`, subscriptionType: "max" },
  oauthAccount: { accountUuid: who, organizationUuid: `org-${who}`, emailAddress: `${who}@example.com` },
});
const write = (file: string, value: object) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 });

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

test("switches to another saved Claude account", async ({ page }, info) => {
  await page.goto("/admin/agent-clis");
  const panel = page.getByRole("region", { name: "Claude accounts" });
  await expect(panel.getByText("work@example.com")).toBeVisible();
  await page.screenshot({ path: `artifacts/479/${info.project.name}.png`, fullPage: true });

  await panel.getByRole("button", { name: "Switch" }).click();
  await expect(panel.locator(".ms-row", { hasText: "work@" }).getByRole("img", { name: "In use" })).toBeVisible();
  const now = JSON.parse(readFileSync(join(claude, ".claude.json"), "utf8"));
  expect(now.oauthAccount.emailAddress).toBe("work@example.com");
});
