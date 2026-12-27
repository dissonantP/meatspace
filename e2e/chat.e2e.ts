import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

/** A space on the fake host, whose agent echoes each prompt back. */
async function space(page: Page) {
  const name = `Chat ${Date.now().toString(36)}`;
  const created = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  expect(created.ok()).toBe(true);
  return { name, id: ((await created.json()) as { id: string }).id };
}
const prompt = (page: Page, id: string, text: string) =>
  page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } });

test("a space's chat: your messages and the agent's Markdown replies, live, in one column that never clips", async ({
  page,
}, info) => {
  const { id } = await space(page);
  await page.goto(`/s/${id}`);
  await expect(chat(page).getByRole("textbox", { name: "Message" })).toBeVisible();

  const long = `**Bold** and \`code\`, then ${"a long line that wraps ".repeat(12)}end.`;
  expect((await prompt(page, id, long)).ok()).toBe(true);
  const user = chat(page).locator(".ms-chat-user");
  const agent = chat(page).locator(".ms-chat-agent");
  await expect(user).toHaveText(long);
  await expect(agent.locator("strong")).toHaveText("Bold");
  await expect(agent.locator("code")).toHaveText("code");

  // The reply on the left and your message on the right of the same column, which takes the log's whole
  // width (the pane beside it, when there's room, is what keeps it to a readable measure); nothing
  // scrolls sideways.
  const [u, a] = [await user.boundingBox(), await agent.boundingBox()];
  expect(u?.x).toBeGreaterThan(a?.x ?? Number.POSITIVE_INFINITY);
  const column = chat(page).locator(".ms-chat-column");
  const width = await column.evaluate((el) => el.getBoundingClientRect().width);
  const room = await chat(page)
    .locator(".ms-chat-log")
    .evaluate((el) => {
      const s = getComputedStyle(el);
      return el.clientWidth - Number.parseFloat(s.paddingLeft) - Number.parseFloat(s.paddingRight);
    });
  expect(width).toBeGreaterThanOrEqual(room - 1);
  const log = chat(page).locator(".ms-chat-log");
  expect(await log.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("chat.png") });

  // A reply that comes in while it's open shows up; a reload keeps the conversation.
  expect((await prompt(page, id, "second")).ok()).toBe(true);
  await expect(agent.last()).toHaveText("echo: second");
  await page.reload();
  await expect(user).toHaveText([long, "second"]);
  await expect(agent).toHaveCount(2);

  // A short reply with its time is one line: the box counts the time's width.
  await page.setViewportSize({ width: 375, height: 812 });
  await page.evaluate(() => localStorage.setItem("ms.showTimestamps", "1"));
  await page.reload();
  const short = await agent.last().boundingBox();
  const time = await agent.last().locator(".ms-time").boundingBox();
  if (!short || !time) throw new Error("the time isn't drawn");
  expect(short.height).toBeLessThan(2 * time.height);
});

test("a message to a sleeping agent shows Waking… until the turn it woke for is done", async ({ page }, info) => {
  const { id } = await space(page);
  expect((await prompt(page, id, "hello")).ok()).toBe(true);
  const agent = (await (await page.request.get(`/api/spaces/${id}/agent`)).json()) as { id: string };
  expect((await page.request.post(`/api/agents/sessions/${agent.id}/sleep`)).ok()).toBe(true);
  // Slow the prompt down, as a wake is, so the row can be seen.
  await page.route(`**/api/spaces/${id}/agent/prompt`, async (route) => {
    await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await page.goto(`/s/${id}`);
  const box = chat(page).getByRole("textbox", { name: "Message" });
  await box.fill("are you there");
  await box.press("Control+Enter");
  await expect(chat(page).getByRole("status").filter({ hasText: "Waking…" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("waking.png") });
  await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("are you there");
  await expect(chat(page).getByRole("status")).toHaveCount(0);
});
