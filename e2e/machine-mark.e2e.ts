import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Which machine a space runs on: its part of the sidebar's tree (task 544), and its name in its header (487).

async function create(page: Page, name: string, host?: string) {
  const data = { name, ...(host && { settings: { host, folder: { kind: "existing", path: FAKE_FOLDER } } }) };
  const res = await page.request.post("/api/spaces", { data });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

test("a space on another machine is under it in the sidebar, and dragging it elsewhere asks first", async ({
  page,
}, info) => {
  const stamp = `${info.project.name} ${Date.now().toString(36).slice(-4)}`;
  const here = `Here ${stamp}`;
  const there = `Away ${stamp}`;
  await create(page, here);
  const id = await create(page, there, FAKE_HOST);
  await page.goto(`/s/${id}/chat`);
  const header = page.getByRole("region", { name: there }).locator("header");
  await expect(header.getByTitle(`On ${FAKE_HOST}`)).toBeVisible();

  const phone = (page.viewportSize()?.width ?? 0) <= 700;
  if (phone) await page.getByRole("button", { name: /sidebar/i }).click();
  const nav = page.getByRole("complementary", { name: "Navigator" });
  const row = (name: string) => nav.locator(".ms-row", { has: page.getByRole("button", { name, exact: true }) });
  // Each is under the machine it runs on, which says it for the row.
  const part = (host: string) => nav.getByRole("region", { name: `Spaces on ${host}` });
  await expect(part(FAKE_HOST).getByRole("button", { name: there, exact: true })).toBeVisible();
  // This machine's spaces have no part of their own: its row heads them.
  await expect(nav.getByRole("button", { name: here, exact: true })).toBeVisible();
  await expect(row(there).getByRole("img", { name: /^On / })).toHaveCount(0);
  // The machine's name lines up with this machine's, and its caret follows it, as a space's does.
  const local = await nav.getByRole("button", { name: "local", exact: true }).boundingBox();
  const name = await part(FAKE_HOST).getByRole("button", { name: FAKE_HOST, exact: true }).boundingBox();
  const caret = await nav.getByRole("button", { name: `Collapse ${FAKE_HOST}` }).boundingBox();
  expect(name?.x).toBe(local?.x);
  expect(caret?.x).toBeGreaterThanOrEqual((name?.x ?? 0) + (name?.width ?? 0) - 1);
  await page.screenshot({ path: info.outputPath("machine.png") });

  // Closed, a machine's part shows none of its spaces, also after a reload.
  await nav.getByRole("button", { name: `Collapse ${FAKE_HOST}` }).click();
  await expect(nav.getByRole("button", { name: there, exact: true })).toHaveCount(0);
  await page.reload();
  if (phone) await page.getByRole("button", { name: /sidebar/i }).click();
  await nav.getByRole("button", { name: `Expand ${FAKE_HOST}` }).click();

  // Dropped on another machine, a space is asked about before it moves.
  if (!phone) {
    // The drag's events sent to both rows, not dragTo: in a long sidebar that scrolls mid-drag and picks up another row.
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    const source = nav.getByRole("button", { name: there, exact: true });
    const target = nav.getByRole("button", { name: "local", exact: true });
    await source.dispatchEvent("dragstart", { dataTransfer });
    await target.dispatchEvent("dragover", { dataTransfer });
    await target.dispatchEvent("drop", { dataTransfer });
    await source.dispatchEvent("dragend", { dataTransfer });
    const dialog = page.getByRole("dialog", { name: `Move ${there} to local` });
    await expect(dialog).toBeVisible();
    await page.screenshot({ path: info.outputPath("move.png") });
    await page.keyboard.press("Escape");
    await expect(part(FAKE_HOST).getByRole("button", { name: there, exact: true })).toBeVisible();
  }
});
