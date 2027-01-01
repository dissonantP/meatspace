import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { standInKind } from "../server/src/environments/testing/kind";

// An ephemeral environment, with a vendor made of plain commands (server/src/environments/testing).
test.skip(!!process.env.MEATSPACE_E2E_URL, "starts machines next to the server playwright.config.ts starts");

const root = realpathSync(mkdtempSync(join(tmpdir(), "environments-e2e-")));

type Listed = { name: string; kind: string; state: string; spaces: { id: string }[] };
const list = async (page: Page, kind: string): Promise<Listed[]> =>
  (await (await page.request.get("/api/environments")).json()).environments.filter((e: Listed) => e.kind === kind);

test.afterEach(async ({ page }, info) => {
  for (const kind of [`Stand-in ${info.project.name}`, `Broken ${info.project.name}`]) {
    for (const e of await list(page, kind)) {
      for (const s of e.spaces) await page.request.delete(`/api/spaces/${s.id}`);
      // Nothing was made for a create that failed, so there's nothing its delete command could remove.
      await page.request.delete(`/api/environments/${e.name}${kind.startsWith("Broken") ? "?forget=true" : ""}`);
    }
    await expect.poll(async () => (await list(page, kind)).length).toBe(0);
    await page.request.delete(`/api/environments/kinds/${encodeURIComponent(kind)}`);
  }
});
test.afterAll(() => rmSync(root, { recursive: true, force: true }));

/** As typed in the form: only a word with a space or a brace needs quotes. */
const words = (list: readonly string[]) => list.map((w) => (/[ ;]/.test(w) ? `'${w}'` : w)).join(" ");

async function addKind(page: Page, name: string, createCommand?: string[]) {
  const kind = standInKind(root);
  await page.goto("/admin/hosts");
  await page.getByRole("button", { name: "Add type" }).click();
  const dialog = page.getByRole("dialog", { name: "Add type" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByLabel("Create command").fill(words(createCommand ?? kind.createCommand));
  await dialog.getByLabel("Command to reach it").fill(words(kind.prefix));
  await dialog.getByLabel("Delete command").fill(words(kind.deleteCommand));
  return dialog;
}

async function newSpaceOn(page: Page, name: string, kind: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "New space" }).first().click();
  const dialog = page.getByRole("dialog", { name: "New space" });
  await dialog.getByLabel("Name").fill(name);
  await dialog.getByRole("combobox", { name: "Machine" }).click();
  await page.getByRole("option", { name: `New ${kind}` }).click();
  return dialog;
}

test("a kind is set up, a space gets a new environment of it, and both are deleted", async ({ page }, info) => {
  test.setTimeout(120_000);
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  const kind = `Stand-in ${info.project.name}`;
  const kindDialog = await addKind(page, kind);
  await shot("1-kind");
  await kindDialog.getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("button", { name: kind, exact: true })).toBeVisible();

  const form = await newSpaceOn(page, `On ${kind}`, kind);
  await expect(form.getByRole("radio", { name: "Auto" })).toHaveCount(0);
  await shot("2-new-space");
  await form.getByRole("button", { name: "Create" }).click();
  await expect.poll(async () => (await list(page, kind))[0]?.state, { timeout: 60_000 }).toBe("ready");
  const [environment] = await list(page, kind);
  await expect(page.locator(".ms-env")).toHaveCount(0);

  await page.getByRole("textbox", { name: /message/i }).fill("hello");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByRole("tabpanel", { name: "Chat" }).getByText("echo: hello")).toBeVisible({ timeout: 60_000 });

  await page.goto("/admin/hosts");
  await expect(page.getByRole("region", { name: "Environments", exact: true })).toContainText(environment?.name ?? "");
  await shot("5-admin");

  await page.goto(`/s/${environment?.spaces[0]?.id}`);
  await page
    .getByRole("region", { name: `On ${kind}` })
    .getByRole("button", { name: "More", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("switch", { name: "Also delete its environment" }).check();
  await expect(dialog.getByText("No unpushed git work.")).toBeVisible({ timeout: 30_000 });
  await shot("6-delete");
  await dialog.getByRole("button", { name: "Delete" }).click();
  await expect.poll(async () => (await list(page, kind)).length, { timeout: 30_000 }).toBe(0);
});

test("one being made shows what's happening, and a failed one what the command said", async ({ page }, info) => {
  test.setTimeout(120_000);
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  const kind = `Broken ${info.project.name}`;
  const script = 'echo "asking the vendor for a machine"; sleep 8; echo "quota exceeded: 3 of 3 in use" >&2; exit 1';
  const dialog = await addKind(page, kind, ["sh", "-c", script.replaceAll("'", ""), "{name}"]);
  await dialog.getByRole("button", { name: "Save" }).click();
  const form = await newSpaceOn(page, `On ${kind}`, kind);
  await form.getByRole("button", { name: "Create" }).click();

  const status = page.locator(".ms-env");
  await expect(status).toContainText("Creating it…");
  await expect(status).toContainText("asking the vendor for a machine");
  await shot("3-creating");
  await expect(status).toContainText("quota exceeded: 3 of 3 in use", { timeout: 30_000 });
  await expect(status.getByRole("button", { name: "Try again" })).toBeVisible();
  await shot("4-failed");
});
