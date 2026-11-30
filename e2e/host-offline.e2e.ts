import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST, hostUp } from "../playwright.config";

// Its host runs the fake agent of the server playwright.config.ts starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const dock = (page: Page) => page.getByRole("navigation", { name: "Open spaces" });
const toggle = (page: Page) => page.getByRole("button", { name: "Toggle spaces sidebar" });
const phone = (page: Page) => (page.viewportSize()?.width ?? 0) <= 700;

test("a space whose host is offline shows it in its header, chat, navigator row and dock tab, until the host is back", async ({
  page,
}, info) => {
  // A host of its own each time: one whose agent process has started stays up, wherever the flag is.
  const host = `offline-${info.project.name}-${Date.now().toString(36)}`;
  const flag = hostUp(host);
  const hosts: { name: string; command: string[] }[] = await (await page.request.get("/api/hosts")).json();
  const fakeAgent = hosts.find((h) => h.name === FAKE_HOST)?.command.at(-1);
  const added = await page.request.put(`/api/hosts/${host}`, {
    data: { command: ["sh", "-c", `test -e ${flag} || exit 255; ${fakeAgent}`], roots: [tmpdir()] },
  });
  expect(added.ok()).toBe(true);

  const name = `On ${host} ${Date.now().toString(36)}`;
  const created = await page.request.post("/api/spaces", {
    data: { name, settings: { host, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  const local = `Local ${Date.now().toString(36)}`;
  expect((await page.request.post("/api/spaces", { data: { name: local } })).ok()).toBe(true);

  // The periodic check tries the host the space is on and marks it offline, with nothing sent there.
  await expect
    .poll(async () => (await (await page.request.get(`/api/spaces/${id}`)).json()).offlineHost, { timeout: 30_000 })
    .toBe(host);
  // Its agent can't start there.
  const prompt = await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "hello" } });
  expect(prompt.status()).toBe(502);

  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("meatspace.dock"));
  await page.goto(`/s/${id}`);

  const header = page.getByRole("region", { name, exact: true }).getByRole("heading", { name });
  const chip = header.locator(".ms-offline-chip");
  await expect(chip).toHaveText(`${host}offline`);
  await expect(chip).toHaveAttribute("title", `${host} offline`);
  await expect(chip).toBeInViewport();
  // The space opens on its chat, which says so too.
  const note = page.getByRole("tabpanel", { name: "Chat" }).getByRole("status");
  await expect(note).toHaveText(`${host} is offline`);
  const tab = dock(page).locator(".ms-dock-item", { hasText: name });
  await expect(tab.getByRole("img", { name: `${host} offline` })).toBeVisible();

  if (phone(page)) await toggle(page).click();
  const row = navigator(page).locator(".ms-row", { hasText: name });
  await expect(row.getByRole("img", { name: `${host} offline` })).toBeVisible();
  // A space on a host that's up has no mark.
  await expect(navigator(page).locator(".ms-row", { hasText: local }).locator(".ms-offline")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("offline.png") });
  if (phone(page)) await toggle(page).click();

  // A reload keeps it.
  await page.reload();
  await expect(chip).toBeVisible();

  // The host is back: the periodic check reaches it, and every mark clears without a reload.
  writeFileSync(flag, "");
  await expect(chip).toHaveCount(0, { timeout: 30_000 });
  await expect(note).toHaveCount(0);
  await expect(tab.locator(".ms-offline")).toHaveCount(0);
  if (phone(page)) await toggle(page).click();
  await expect(row.locator(".ms-offline")).toHaveCount(0);
  expect(await (await page.request.get(`/api/spaces/${id}`)).json()).not.toHaveProperty("offlineHost");
  const again = await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "hello again" } });
  expect(again.ok()).toBe(true);
});
