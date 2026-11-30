import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for task 099. The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

async function space(page: Page) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Chat QA ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  return ((await created.json()) as { id: string }).id;
}
const prompt = (page: Page, id: string, text: string) =>
  page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } });

/** Nothing in the chat scrolls sideways, and every message sits inside the column. */
async function expectNoClipping(page: Page) {
  const fits = await chat(page)
    .locator(".ms-chat-log")
    .evaluate((log) => {
      const column = log.querySelector(".ms-chat-column") as HTMLElement;
      const c = column.getBoundingClientRect();
      return (
        log.scrollWidth <= log.clientWidth &&
        document.documentElement.scrollWidth <= window.innerWidth &&
        [...column.children].every((m) => {
          const r = m.getBoundingClientRect();
          return r.left >= c.left - 0.5 && r.right <= c.right + 0.5 && m.scrollWidth <= m.clientWidth + 1;
        })
      );
    });
  expect(fits).toBe(true);
}

test("a space with history: long messages wrap in the column, a reply streams in, and a reload during a turn keeps going", async ({
  page,
}, info) => {
  const id = await space(page);
  // History before the chat is opened, with an unbroken token and lines that must wrap.
  const long = `First line\n${"x".repeat(400)}\n${"words that wrap ".repeat(30)}`;
  expect((await prompt(page, id, long)).ok()).toBe(true);
  await expect
    .poll(async () => ((await (await page.request.get(`/api/spaces/${id}/agent`)).json()) as unknown) !== null)
    .toBe(true);

  await page.goto(`/s/${id}`);
  const user = chat(page).locator(".ms-chat-user");
  const agent = chat(page).locator(".ms-chat-agent");
  await expect(user).toHaveCount(1);
  await expect(agent).toContainText("echo: First line");
  await expectNoClipping(page);

  // A turn that's still running: a reload in the middle of it, then the reply that follows arrives live.
  expect((await prompt(page, id, "wait")).ok()).toBe(true);
  await expect(user.last()).toHaveText("wait");
  expect((await prompt(page, id, "after the reload")).ok()).toBe(true);
  await page.reload();
  await expect(user.first()).toContainText("First line");
  await expect(user.nth(1)).toHaveText("wait");
  const cancelled = await page.request.post(`/api/spaces/${id}/agent/cancel`, { data: {} });
  expect(cancelled.ok(), await cancelled.text()).toBe(true);
  await expect(agent.last()).toContainText("after the reload");
  await expect(user.last()).toContainText("after the reload");
  // Nothing doubled up by the reload.
  await expect(user).toHaveCount(3);
  await expect(agent).toHaveCount(2);
  await expectNoClipping(page);
  await page.screenshot({ path: info.outputPath("chat-qa.png"), fullPage: true });
});
