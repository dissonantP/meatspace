import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { saveClientConfig } from "../server/src/client/config";
import { run } from "../server/src/client/run";
import { fakeBox } from "../server/src/machines/testing/box";

// Sharing with other machines, with review (task 517): a hook waits, is reviewed from the top bar, and runs there.

/** The Claude folder of the server under test (playwright.config.ts). */
const CLAUDE = join(tmpdir(), `meatspace-e2e-${process.env.MEATSPACE_E2E_PORT ?? 8197}`, "claude");

const put = (root: string, path: string, text: string, mode = 0o644) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text, { mode });
};

test("a new hook waits for approval, and reaches the machine once it has it", async ({ page }, info) => {
  // The files are looked at again only every half minute.
  test.setTimeout(150_000);
  const stamp = `${info.project.name}-${Date.now().toString(36).slice(-4)}`;
  const [machine, hook] = [`box-${stamp}`, `guard-${stamp}`];
  const box = fakeBox();
  const there = mkdtempSync(join(realpathSync(tmpdir()), "box-claude-"));
  process.env.CLAUDE_CONFIG_DIR = there;
  const config = { folders: [box.home], terminals: false, sharedInstructions: true, sharedCode: true };
  saveClientConfig(box.dir, config);
  const stop = new AbortController();
  const running = run(box.dir, { log: () => undefined, signal: stop.signal });
  const folder = `skills/${hook}`;
  // A skill the machine already has its own version of.
  const own = `own-${stamp}`;
  const held = `held-${stamp}`;
  try {
    put(CLAUDE, `skills/${own}/SKILL.md`, "shared");
    put(there, `skills/${own}/SKILL.md`, "the machine's");
    put(CLAUDE, `${folder}/.claude-plugin/plugin.json`, JSON.stringify({ name: hook }));
    const command = '"${CLAUDE_PLUGIN_ROOT}/scripts/check"';
    const handler = { type: "command", command };
    put(CLAUDE, `${folder}/hooks/hooks.json`, JSON.stringify({ hooks: { PreToolUse: [{ hooks: [handler] }] } }));
    put(CLAUDE, `${folder}/scripts/check`, "#!/no/such/shell\nexit 0\n", 0o755);
    await page.request.put(`/api/hosts/${machine}`, { data: { client: true, prefix: box.prefix } });

    await page.goto("/");
    const icon = page.getByRole("banner").getByRole("button", { name: /needs? you$/ });
    await expect(icon).toBeVisible({ timeout: 30_000 });
    await icon.click();
    await expect(page).toHaveURL(/\/admin\/overview/);
    await expect(page.getByText(`New hook to review: ${hook}`).first()).toBeVisible({ timeout: 30_000 });
    expect(existsSync(join(there, folder))).toBe(false);

    const need = (name: string) => page.locator(".ms-need", { hasText: `New hook to review: ${name}` });
    await need(hook).getByRole("button", { name: "Review" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("can allow things without asking");
    await expect(dialog).toContainText("/no/such/shell");
    await page.screenshot({ path: info.outputPath("review.png") });
    await dialog.getByRole("button", { name: "Approve" }).click();
    await expect(dialog).toBeHidden();

    await expect.poll(() => existsSync(join(there, folder, "hooks/hooks.json")), { timeout: 20_000 }).toBe(true);
    expect(readFileSync(join(there, folder, "scripts/check"), "utf8")).toContain("exit 0");

    // The page that's gone leads to the Overview.
    await page.goto("/admin/sharing");
    await expect(page.getByRole("heading", { name: "Overview" })).toBeVisible();

    // A file that isn't copied is said, with why; the Overview isn't needed to find it.
    put(CLAUDE, `skills/${held}/SKILL.md`, "held");
    put(CLAUDE, `skills/${held}/api-token.txt`, "not a real one");
    await page.goto("/admin/instructions");
    const not = page.getByRole("region", { name: "Not copied" });
    await not.locator("summary").click();
    const token = `skills/${held}/api-token.txt`;
    await expect(not).toContainText("Held back: its name suggests it holds a secret");
    await page.screenshot({ path: info.outputPath("not-copied.png"), fullPage: true });

    // Copied anyway by the user's click, after looking: the dialog says who gets it, and shows it only when asked.
    await expect.poll(() => existsSync(join(there, `skills/${held}/SKILL.md`)), { timeout: 40_000 }).toBe(true);
    await not.getByRole("button", { name: `Copy ${token} anyway` }).click();
    await expect(dialog).toContainText(`It's copied to`);
    await expect(dialog).toContainText(machine);
    await expect(dialog).not.toContainText("not a real one");
    const sendIt = dialog.getByRole("button", { name: "Copy anyway" });
    await expect(sendIt).toBeDisabled();
    await page.screenshot({ path: info.outputPath("send-ask.png") });
    await dialog.getByRole("button", { name: "Show file" }).click();
    await expect(dialog).toContainText("not a real one");
    await page.screenshot({ path: info.outputPath("send-anyway.png") });
    await sendIt.click();
    await expect.poll(() => existsSync(join(there, token)), { timeout: 20_000 }).toBe(true);
    const sent = page.getByRole("region", { name: "Copied anyway" });
    await expect(sent).toContainText(token);

    // Changed, it's held back again: the machine keeps the version it has.
    put(CLAUDE, token, "another");
    await expect(not).toContainText("Changed since you copied it", { timeout: 20_000 });
    expect(readFileSync(join(there, token), "utf8")).toBe("not a real one");

    // What needs an OK: only what stops asking is asked about.
    const setting = page.getByRole("combobox", { name: "What needs your OK" });
    const choose = async (name: string) => {
      await setting.click();
      await page.getByRole("option", { name, exact: true }).click();
    };
    await expect(setting).toHaveText("Hooks and workflows");
    await choose("Everything");
    await expect(dialog).toBeHidden();
    await expect(setting).toHaveText("Everything");
    await choose("Nothing");
    await expect(dialog).toContainText("will then run on your other machines without you seeing them first");
    await page.screenshot({ path: info.outputPath("stop-asking.png") });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(setting).toHaveText("Everything");
    await choose("Hooks and workflows");
    await dialog.getByRole("button", { name: "Stop asking" }).click();
    await expect(setting).toHaveText("Hooks and workflows");
    // The choice shows at once; its types are saved one by one, the output styles last.
    const reviewed = async () => (await (await page.request.get("/api/sharing")).json()).reviewed;
    await expect.poll(async () => Object.values(await reviewed()).filter(Boolean).length).toBe(2);
    await page.request.put("/api/sharing/review", { data: { type: "skills", on: true } });
    await expect(setting).toHaveText("Some types: Skills, Workflows, Hooks", { timeout: 20_000 });
    await page.screenshot({ path: info.outputPath("some-types.png"), fullPage: true });
    await page.request.put("/api/sharing/review", { data: { type: "skills", on: false } });

    // It can't run there, which the Overview's row opens to on the machine's page.
    await page.goto("/admin/overview");
    await page.getByRole("button", { name: "Open hook" }).first().click({ timeout: 20_000 });
    await expect(page).toHaveURL(new RegExp(`/admin/hosts/${machine}/hooks`));
    const copied = page.getByRole("region", { name: `Copied to ${machine}` });
    await expect(copied.getByRole("checkbox", { name: new RegExp(`^${hook} broken`) })).toBeVisible();
    await expect(copied).toContainText("isn't installed");
    await expect(copied).toContainText("1 keeps its own version");
    await expect(copied).toContainText("can't run there");
    await copied.locator("summary", { hasText: "Skills" }).click();
    await expect(copied.getByRole("checkbox", { name: new RegExp(`^${own} keeps its own`) })).toBeVisible();
    await page.screenshot({ path: info.outputPath("broken.png"), fullPage: true });

    // A hook of settings.json is offered, and moved. One width only: the file is the run's, not the test's.
    if (info.project.name === "laptop") {
      await page.goto("/admin/instructions");
      const moved = `moved-${stamp}`;
      put(CLAUDE, `hooks/${moved}.sh`, "#!/bin/sh\nexit 0\n", 0o755);
      const command = `$HOME/.claude/hooks/${moved}.sh`;
      // The test's Claude folder stands for ~/.claude.
      const settings = {
        hooks: { Stop: [{ hooks: [{ type: "command", command: command.replace("$HOME/.claude", CLAUDE) }] }] },
      };
      put(CLAUDE, "settings.json", JSON.stringify(settings));
      const offered = page.getByRole("region", { name: "Hooks in your settings file" });
      await offered.getByRole("button", { name: new RegExp(`^${moved}`) }).click();
      const name = dialog.getByRole("textbox", { name: "Name" });
      await name.fill("Bad Name");
      await expect(name).toHaveAccessibleDescription(/Use only lowercase letters, digits and dashes/);
      await page.screenshot({ path: info.outputPath("share.png") });
      await name.fill(moved);
      await dialog.getByRole("button", { name: "Move it" }).click();
      await expect(dialog).toBeHidden();
      // Other tests write other settings there.
      expect(JSON.parse(readFileSync(join(CLAUDE, "settings.json"), "utf8")).hooks).toEqual({});
      await page.goto("/admin/overview");
      await expect(need(moved)).toBeVisible({ timeout: 20_000 });
      rmSync(join(CLAUDE, "skills", moved), { recursive: true, force: true });
    }

    // Unticked, it goes from the machine.
    await page.goto(`/admin/hosts/${machine}`);
    await copied.locator("summary", { hasText: "Hooks" }).click();
    await copied.getByRole("checkbox", { name: new RegExp(`^${hook}`) }).click();
    await expect.poll(() => existsSync(join(there, folder)), { timeout: 20_000 }).toBe(false);
  } finally {
    await page.request.delete(`/api/hosts/${machine}`);
    stop.abort();
    await running;
    delete process.env.CLAUDE_CONFIG_DIR;
    rmSync(join(CLAUDE, folder), { recursive: true, force: true });
    rmSync(join(CLAUDE, "skills", own), { recursive: true, force: true });
    rmSync(join(CLAUDE, "skills", held), { recursive: true, force: true });
    await page.request.put("/api/sharing/review", { data: { type: "skills", on: false } });
    rmSync(there, { recursive: true, force: true });
  }
});
