import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { saveClientConfig } from "../server/src/client/config";
import { run } from "../server/src/client/run";
import { fakeBox } from "../server/src/machines/testing/box";
import { ownServer } from "./own-server";

// A server of its own, in first run with no logged-in Claude, and another machine that has one: the real client, run
// in this process, so its `claude` is the first on this PATH.

test.skip(({ viewport }) => viewport?.width !== 1440, "one width");

/** The page as it is on a laptop and a phone. */
const shoot = async (page: Page, name: string) => {
  const usual = page.viewportSize();
  await page.screenshot({ path: `artifacts/492/laptop-${name}.png`, fullPage: true });
  await page.setViewportSize({ width: 375, height: 812 });
  await page.screenshot({ path: `artifacts/492/phone-${name}.png`, fullPage: true });
  if (usual) await page.setViewportSize(usual);
};

function fakeClaude() {
  const bin = mkdtempSync(join(tmpdir(), "box-claude-"));
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
case "$1 $2" in
  "--version "*) echo "2.1.0 (Claude Code)";;
  "auth status") echo '{"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty"}';;
  *) cat >/dev/null; echo "written on devbox";;
esac
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  return bin;
}

test("first run with a logged-in Claude only on another machine, which then does the background work", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const server = ownServer(Number(process.env.MEATSPACE_E2E_PORT ?? 8197) + 90);
  const usual = process.env.PATH;
  process.env.PATH = `${fakeClaude()}${delimiter}${usual}`;
  const box = fakeBox();
  const stop = new AbortController();
  saveClientConfig(box.dir, { folders: [box.home], terminals: false, claudeAccounts: false });
  const client = run(box.dir, { log: () => undefined, signal: stop.signal });
  try {
    await server.start();
    await page.context().clearCookies();
    await page.goto(server.setupLink() as string);
    await page.getByRole("textbox", { name: "New password", exact: true }).fill("a made-up password");
    await page.getByRole("textbox", { name: "Confirm new password" }).fill("a made-up password");
    await page.getByRole("button", { name: "Set password" }).click();
    const start = page.getByRole("button", { name: "Start" });
    await expect(page.getByText("Or use another machine")).toBeVisible();
    await expect(start).toBeDisabled();

    const api = `${server.base}/api`;
    expect((await page.request.put(`${api}/hosts/devbox`, { data: { client: true, prefix: box.prefix } })).ok()).toBe(
      true,
    );
    await page.reload();
    const setup = page.getByRole("region", { name: "Or use another machine" });
    const picker = setup.getByRole("combobox", { name: "Background work on" });
    await expect(picker).toBeVisible();
    await shoot(page, "first-run-before-access");
    expect((await page.request.put(`${api}/reporting/machine`, { data: { host: "devbox" } })).status()).toBe(409);

    expect((await page.request.put(`${api}/hosts/devbox/level`, { data: { level: "full" } })).ok()).toBe(true);
    await page.reload();
    await picker.click();
    await page.getByRole("option", { name: "devbox" }).click();
    await expect(start).toBeEnabled({ timeout: 20_000 });
    await shoot(page, "first-run-ready");
    await start.click();
    await expect(page.getByRole("textbox", { name: "Message" })).toBeVisible({ timeout: 20_000 });
    const home = await (await page.request.get(`${api}/spaces`)).json();
    expect(home.settings.host).toBe("devbox");

    await page.goto(`${server.base}/admin/reporting`);
    const panel = page.getByRole("region", { name: "Background work", exact: true });
    await expect(panel).toBeVisible();
    await shoot(page, "reporting");

    stop.abort();
    await client;
    await page.reload();
    await expect(panel.getByText("devbox is offline")).toBeVisible({ timeout: 30_000 });
    await shoot(page, "reporting-offline");
    expect((await page.request.delete(`${api}/hosts/devbox`)).status()).toBe(409);
  } finally {
    stop.abort();
    await client;
    await server.stop();
    process.env.PATH = usual;
  }
});
