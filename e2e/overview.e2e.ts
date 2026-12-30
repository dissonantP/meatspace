import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { saveClientConfig } from "../server/src/client/config";
import { run } from "../server/src/client/run";
import { fakeBox } from "../server/src/machines/testing/box";

// Admin's Overview (task 522): what needs the user pops up, links to its line, and is fixed with the line's button.

/** The Claude folder of the server under test (playwright.config.ts). */
const CLAUDE = join(tmpdir(), `meatspace-e2e-${process.env.MEATSPACE_E2E_PORT ?? 8197}`, "claude");

const put = (root: string, path: string, text: string) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
};
const style = (body: string) => `---\nname: brief\ndescription: Short\n---\n${body}\n`;

test("sharing that's off is turned on, and a file of the machine's own replaced", async ({ page }, info) => {
  test.setTimeout(240_000);
  const stamp = `${info.project.name}-${Date.now().toString(36).slice(-4)}`;
  const [machine, file] = [`box-${stamp}`, `output-styles/brief-${stamp}.md`];
  const box = fakeBox();
  const skill = `tool-${stamp}`;
  const there = mkdtempSync(join(realpathSync(tmpdir()), "box-claude-"));
  process.env.CLAUDE_CONFIG_DIR = there;
  // The client takes a Meatspace under its home for one on the box, which isn't offered sharing: the box has none.
  const home = process.env.HOME;
  process.env.HOME = box.home;
  saveClientConfig(box.dir, { folders: [box.home], terminals: false });
  put(CLAUDE, file, style("shared"));
  // The fake agent (playwright.config.ts) answers with what follows a "Log:" line it was given.
  put(there, file, style("its own\nLog:\nTheirs says more."));
  const stop = new AbortController();
  const running = run(box.dir, { log: () => undefined, signal: stop.signal });
  const line = (title: RegExp) => page.locator(".ms-need", { hasText: machine }).filter({ hasText: title });
  try {
    await page.goto("/");
    await page.request.put(`/api/hosts/${machine}`, { data: { client: true, prefix: box.prefix } });

    // Or folded behind what's more urgent, left by other tests, as "and 2 more".
    const popup = page.locator(".ms-toast", { hasText: new RegExp(`aren't copied to ${machine}|and \\d+ more`) });
    await expect(popup).toBeVisible({ timeout: 40_000 });
    await page.screenshot({ path: info.outputPath("popup.png") });
    await popup.getByRole("button").first().click();
    // To its line, or to the list where more than one thing is new.
    await expect(page).toHaveURL(/\/admin\/overview(\/text-off|$)/);
    // Not the line about hooks, which follows where another test left some.
    const off = line(/styles.* aren't copied/);
    // The pop-up that was opened may have been up before this machine connected.
    await expect(off).toBeVisible({ timeout: 40_000 });
    await page.screenshot({ path: info.outputPath("overview.png") });
    // It was popped up once.
    await page.reload();
    await expect(off).toBeVisible();
    await expect(popup).toHaveCount(0);

    await off.getByRole("button", { name: "Turn on" }).click();
    await expect(off).toHaveCount(0, { timeout: 40_000 });
    const own = line(/has its own version/);
    await expect(own).toBeVisible({ timeout: 30_000 });
    await page.screenshot({ path: info.outputPath("own.png") });
    await expect(own).toContainText(`brief-${stamp}.md differs from yours`);
    // Also from the machine's row in Instructions, in place of its dialog.
    await page.goto("/admin/instructions");
    await page.getByRole("button", { name: new RegExp(`^${machine}( |$)`) }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Show differences" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(1);
    await expect(page.getByRole("dialog")).toContainText("+ shared", { timeout: 20_000 });
    await page.screenshot({ path: info.outputPath("from-instructions.png") });
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
    await page.goto("/admin/overview");

    await own.getByRole("button", { name: "Show differences" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("- its own", { timeout: 20_000 });
    await expect(dialog).toContainText("+ shared");
    await page.screenshot({ path: info.outputPath("differences.png") });
    await dialog.getByRole("button", { name: "Quick review by an agent" }).click();
    await expect(dialog.getByRole("region", { name: "Agent's review" })).toContainText("Theirs says more.", {
      timeout: 30_000,
    });
    await page.screenshot({ path: info.outputPath("reviewed.png") });
    // Looking and asking changed nothing.
    expect(readFileSync(join(there, file), "utf8")).toContain("its own");
    await dialog.getByRole("button", { name: "Use shared version" }).click();
    await expect(dialog).toBeHidden({ timeout: 40_000 });
    await expect(own).toHaveCount(0, { timeout: 40_000 });
    expect(readFileSync(join(there, file), "utf8")).toContain("shared");

    await page.goto("/admin/sharing");
    await expect(page.getByRole("region", { name: "Machines" })).toContainText(machine);
    await page.screenshot({ path: info.outputPath("sharing.png"), fullPage: true });

    // Changed there again: kept from the dialog, it can still be looked at from Sharing, and taken back.
    put(there, file, style("changed again"));
    put(CLAUDE, file, style("shared anew"));
    await page.goto("/admin/overview");
    await expect(own).toBeVisible({ timeout: 60_000 });
    await own.getByRole("button", { name: "Show differences" }).click();
    await expect(dialog).toContainText("- changed again", { timeout: 20_000 });
    await dialog.getByRole("button", { name: "Keep its own" }).click();
    await expect(own).toHaveCount(0, { timeout: 40_000 });
    await page.goto("/admin/sharing");
    const styles = page.getByRole("region", { name: "Output styles" });
    if ((page.viewportSize()?.width ?? 0) <= 700)
      await styles.getByRole("button", { name: new RegExp(`brief-${stamp}`) }).click();
    const where =
      (page.viewportSize()?.width ?? 0) <= 700 ? dialog : styles.getByRole("row", { name: new RegExp(stamp) });
    await where.getByRole("button", { name: "Show differences" }).click();
    const differences = page.getByRole("dialog", { name: `How ${machine}'s version differs` });
    await expect(differences).toContainText("- changed again", { timeout: 20_000 });
    await page.screenshot({ path: info.outputPath("from-sharing.png") });
    await differences.getByRole("button", { name: "Use shared version" }).click();
    await expect(differences).toBeHidden();
    await expect.poll(() => readFileSync(join(there, file), "utf8"), { timeout: 40_000 }).toContain("shared anew");

    // A kept script is only replaced by the command there, which one press does, having said so.
    const script = `skills/${skill}/run.sh`;
    put(there, script, "echo its own\n");
    put(CLAUDE, script, "echo shared\n");
    put(CLAUDE, `skills/${skill}/SKILL.md`, `---\nname: ${skill}\ndescription: Runs\n---\nRun it.\n`);
    await page.goto("/admin/overview");
    await expect(own).toBeVisible({ timeout: 60_000 });
    await own.getByRole("button", { name: "Show differences" }).click();
    await dialog.getByRole("button", { name: "Keep its own" }).click();
    await expect(own).toHaveCount(0, { timeout: 40_000 });
    await page.goto("/admin/sharing");
    const skills = page.getByRole("region", { name: "Skills" });
    if ((page.viewportSize()?.width ?? 0) <= 700) await skills.getByRole("button", { name: new RegExp(skill) }).click();
    const row =
      (page.viewportSize()?.width ?? 0) <= 700 ? dialog : skills.getByRole("row", { name: new RegExp(skill) });
    await row.getByRole("button", { name: "Use shared", exact: true }).click();
    await expect(differences).toContainText(`replaces all of ${machine}'s own versions of ${skill}`, {
      timeout: 20_000,
    });
    await page.screenshot({ path: info.outputPath("script.png") });
    await differences.getByRole("button", { name: "Use shared version" }).click();
    await expect(differences).toBeHidden({ timeout: 40_000 });
    await expect.poll(() => readFileSync(join(there, script), "utf8"), { timeout: 40_000 }).toBe("echo shared\n");
    await page.goto("/admin/hosts");
    await page.screenshot({ path: info.outputPath("hosts.png") });
    await page.goto("/admin");
    await page.screenshot({ path: info.outputPath("admin.png"), fullPage: true });
  } finally {
    await page.request.delete(`/api/hosts/${machine}`);
    stop.abort();
    await running;
    delete process.env.CLAUDE_CONFIG_DIR;
    process.env.HOME = home;
    rmSync(join(CLAUDE, file), { force: true });
    rmSync(join(CLAUDE, "skills", skill), { recursive: true, force: true });
    rmSync(there, { recursive: true, force: true });
  }
});
