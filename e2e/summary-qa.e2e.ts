import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA flows for the Summary tab (task 095). The server playwright.config.ts starts has the fake host
// and a fake summarizer (the summary is the log), so the summary text holds the prompts verbatim.
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the fake host and summarizer of the server playwright.config.ts starts",
);

const settings = { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } };
async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, settings, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
async function work(page: Page, id: string, text: string) {
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
  await expect.poll(async () => (await (await page.request.get(`/api/spaces/${id}/agent`)).json())?.state).toBe("idle");
}
const tabs = (page: Page) => page.getByRole("tablist", { name: "Space" }).getByRole("tab");
const panel = (page: Page) => page.getByRole("tabpanel", { name: "Summary" });
const text = (page: Page) => panel(page).locator(".ms-md");

test("a summary covers the space and all its subspaces, not other spaces, and only what's new", async ({ page }) => {
  const s = Date.now().toString(36);
  const parent = await newSpace(page, `QA parent ${s}`);
  const child = await newSpace(page, `QA child ${s}`, parent);
  const grandchild = await newSpace(page, `QA grandchild ${s}`, child);
  const other = await newSpace(page, `QA other ${s}`);
  await work(page, child, `child job ${s}`);
  await page.goto(`/s/${parent}/summary`);
  await expect(text(page)).toContainText(`child job ${s}`);

  await work(page, grandchild, `grandchild job ${s}`);
  await work(page, parent, `parent job ${s}`);
  await work(page, other, `other job ${s}`);
  await page.reload();
  await expect(text(page)).toContainText(`grandchild job ${s}`);
  await expect(text(page)).toContainText(`parent job ${s}`);
  await expect(text(page)).not.toContainText(`other job ${s}`);
  await expect(text(page)).not.toContainText(`: child job ${s}`);
});

test("each space has its own bookmark: looking at the parent leaves the child's summary new", async ({ page }) => {
  const s = Date.now().toString(36);
  const parent = await newSpace(page, `QA parent ${s}`);
  const child = await newSpace(page, `QA child ${s}`, parent);
  await work(page, child, `shared job ${s}`);
  await page.goto(`/s/${parent}/summary`);
  await expect(text(page)).toContainText(`shared job ${s}`);
  await page.reload();
  await expect(panel(page).getByText(/^Nothing new since/)).toBeVisible();

  await page.goto(`/s/${child}/summary`);
  await expect(panel(page).locator(".ms-summary-head")).toHaveText(/^Everything so far, written/);
  await expect(text(page)).toContainText(`shared job ${s}`);
});

test("a space where nothing happened says so in one line, and the server writes no summary", async ({ page }) => {
  const id = await newSpace(page, `QA quiet ${Date.now().toString(36)}`);
  const body = await (await page.request.get(`/api/spaces/${id}/summary`)).json();
  expect(body.summary).toBeUndefined();
  expect(body.error).toBeUndefined();
  await page.goto(`/s/${id}/summary`);
  await expect(panel(page).getByText("Nothing new", { exact: true })).toBeVisible();
  await expect(panel(page).locator(".ms-summary")).toHaveCount(0);
});

test("after a look, nothing new comes back without a summary being written", async ({ page }) => {
  const id = await newSpace(page, `QA seen ${Date.now().toString(36)}`);
  await work(page, id, "some work");
  const first = await (await page.request.get(`/api/spaces/${id}/summary`)).json();
  expect(first.summary.text).toContain("some work");
  expect((await page.request.post(`/api/spaces/${id}/summary/seen`, { data: { cursor: first.cursor } })).status()).toBe(
    204,
  );
  const again = await (await page.request.get(`/api/spaces/${id}/summary`)).json();
  expect(again.summary).toBeUndefined();
  expect(again.since).toBe(first.cursor.at);
  expect(again.last).toEqual(first.summary);
});

test("the bookmark endpoint refuses bad cursors and unknown spaces", async ({ page }) => {
  const id = await newSpace(page, `QA cursor ${Date.now().toString(36)}`);
  const seen = (data: unknown, space = id) => page.request.post(`/api/spaces/${space}/summary/seen`, { data });
  expect((await seen({})).status()).toBe(400);
  expect((await seen({ cursor: { pos: 1e9, at: new Date().toISOString() } })).status()).toBe(400);
  expect((await seen({ cursor: { pos: 0, at: "2099-01-01T00:00:00.000Z" } })).status()).toBe(400);
  expect((await page.request.get("/api/spaces/no-such-space/summary")).status()).toBe(404);
});

test("on a phone the arrow key goes from Chat to Summary", async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 0) > 700, "phone only");
  const id = await newSpace(page, `QA keys ${Date.now().toString(36)}`);
  await page.goto(`/s/${id}`);
  await tabs(page).filter({ hasText: "Chat" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(tabs(page).filter({ hasText: "Summary" })).toBeFocused();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/summary$`));
});
