import { expect, type Page, test } from "@playwright/test";
import { sleepingMachine } from "../server/src/machines/testing/sleeper";

// A machine that may sleep, as a real client that's stopped while nothing is connected to it.
test.skip(!!process.env.MEATSPACE_E2E_URL, "starts a machine next to the server playwright.config.ts starts");

let machine: Awaited<ReturnType<typeof sleepingMachine>> | undefined;
test.afterEach(async ({ page }, info) => {
  await page.request.delete(`/api/spaces/${info.annotations.find((a) => a.type === "space")?.description}`);
  await page.request.delete(`/api/hosts/sleeper-${info.project.name}`);
  machine?.stop();
});

const reply = (page: Page, text: string) => page.getByRole("tabpanel", { name: "Chat" }).getByText(`echo: ${text}`);

async function send(page: Page, text: string) {
  await page.getByRole("textbox", { name: /message/i }).fill(text);
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(reply(page, text)).toBeVisible({ timeout: 90_000 });
}

test("an idle machine is let go and shows as asleep, and a message wakes it", async ({ page }, info) => {
  // It's let go after a quiet minute.
  test.setTimeout(300_000);
  machine = await sleepingMachine();
  const host = `sleeper-${info.project.name}`;
  const added = await page.request.put(`/api/hosts/${host}`, {
    data: { client: true, prefix: machine.prefix, maySleep: true },
  });
  expect(added.ok()).toBe(true);
  const status = async () =>
    (
      (await (await page.request.get("/api/machines")).json()).machines as {
        name: string;
        asleep?: boolean;
        connected: boolean;
      }[]
    ).find((m) => m.name === host);
  await expect.poll(async () => (await status())?.connected, { timeout: 30_000 }).toBe(true);
  const created = await page.request.post("/api/spaces", {
    data: { name: `On ${host}`, settings: { host, folder: { kind: "auto" } } },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  info.annotations.push({ type: "space", description: id });

  await page.goto(`/s/${id}`);
  await send(page, "hello");

  await expect.poll(async () => (await status())?.asleep, { timeout: 150_000, intervals: [2000] }).toBe(true);
  machine.freeze();
  const chip = page.locator(".ms-offline-chip");
  await expect(chip).toHaveText(`${host}asleep`);
  // Other files' machines may be offline in the same sidebar.
  await expect(page.getByTitle(`${host} offline`)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("asleep.png") });

  await page.goto("/admin/hosts");
  await page.getByRole("button", { name: host, exact: true }).click();
  const dialog = page.getByRole("region", { name: "Settings" });
  await expect(dialog.getByText("Asleep")).toBeVisible();
  await dialog.getByLabel(/^Sleep command on .* \(optional\)$/).scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("setting.png") });
  expect(machine.frozen()).toBe(true);

  await page.goto(`/s/${id}`);
  await send(page, "are you there");
  expect(machine.frozen()).toBe(false);
  await expect(chip).toHaveCount(0);
});
