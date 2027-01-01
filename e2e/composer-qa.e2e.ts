import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for task 100. The fake host is one playwright.config.ts gives the server it starts: its agent
// echoes each prompt back, and "wait" waits until cancelled.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const send = (page: Page) => chat(page).getByRole("button", { name: "Send", exact: true });
const stop = (page: Page) => chat(page).getByRole("button", { name: "Stop" });
const agentState = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}/agent`)).json()) as { state: string } | null)?.state ?? null;

async function openSpace(page: Page) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Composer QA ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  return id;
}

/** The composer's frame sits wholly inside the window, at its bottom: on the status bar, or the window's end while that steps aside. */
async function expectComposerAtBottom(page: Page) {
  // Read once the page has laid out again after a change of window size.
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const frame = await chat(page).locator(".ms-composer").boundingBox();
  const statusBar = await page.locator(".ms-statusbar").boundingBox();
  const bottom = statusBar?.y ?? page.viewportSize()?.height ?? 0;
  expect(frame).not.toBeNull();
  if (!frame) return;
  expect(frame.y).toBeGreaterThanOrEqual(0);
  expect(frame.y + frame.height).toBeLessThanOrEqual(bottom + 0.5);
  expect(frame.y + frame.height).toBeGreaterThan(bottom - 20);
}

test("the user flow: first message starts the agent, Stop cancels, a message typed meanwhile queues, a reload keeps it", async ({
  page,
}, info) => {
  const id = await openSpace(page);
  await expect(box(page)).toBeVisible();
  await expect(chat(page).locator(".ms-chat-user, .ms-chat-agent, .ms-state")).toHaveCount(0);
  expect(await agentState(page, id)).toBeNull();
  await page.screenshot({ path: info.outputPath("new-space.png") });

  // Whitespace never sends, by Ctrl-Enter or by button, and starts no agent.
  await box(page).fill(" \n\t ");
  await expect(send(page)).toBeDisabled();
  await box(page).press("Control+Enter");
  expect(await agentState(page, id)).toBeNull();

  // The first message, sent with the button, starts the agent and its reply shows.
  await box(page).fill("hello");
  await send(page).click();
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("echo: hello");

  // A held turn offers Stop, with the box empty, blank or typed in.
  await box(page).fill("wait");
  await box(page).press("Control+Enter");
  await expect(stop(page)).toBeVisible();
  await box(page).fill("   ");
  await expect(stop(page)).toBeVisible();

  // Ctrl-Enter queues the message without showing it as sent yet.
  await box(page).fill("after the wait");
  await expect(stop(page)).toBeVisible();
  await expect(send(page)).toBeEnabled();
  await box(page).press("Control+Enter");
  await expect(box(page)).toHaveValue("");
  await expect(chat(page).locator(".ms-chat-user")).toHaveCount(2);
  await expect(stop(page)).toBeVisible();

  // Stop goes through the CSRF check (no 403) and ends the turn; the queued message then runs.
  const cancel = page.waitForResponse((r) => r.url().endsWith("/agent/cancel"));
  await stop(page).click();
  expect((await cancel).status()).toBe(204);
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("echo: after the wait");
  await expect(chat(page).locator(".ms-chat-user")).toHaveCount(3);
  await expect.poll(() => agentState(page, id)).toBe("idle");
  await expect(stop(page)).toBeHidden();

  await page.reload();
  await expect(chat(page).locator(".ms-chat-user")).toHaveText(["hello", "wait", "after the wait"]);
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("echo: after the wait");
  await expect(send(page)).toBeDisabled();
  await page.screenshot({ path: info.outputPath("after-reload.png") });
});

test("the composer stays at the bottom over a long history, scrolled anywhere, and above a phone's keyboard", async ({
  page,
}, info) => {
  const id = await openSpace(page);
  for (let i = 0; i < 12; i++) {
    const res = await page.request.post(`/api/spaces/${id}/agent/prompt`, {
      data: { text: `message ${i}\n${"words that fill the log ".repeat(20)}` },
    });
    expect(res.ok()).toBe(true);
    await expect.poll(() => agentState(page, id)).toBe("idle");
  }
  await page.reload();
  await expect(chat(page).locator(".ms-chat-agent")).toHaveCount(12);
  const log = chat(page).locator(".ms-chat-log");
  expect(await log.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expectComposerAtBottom(page);
  // The page itself never scrolls: only the log does.
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);

  await log.evaluate((el) => el.scrollTo(0, 0));
  await page.mouse.wheel(0, -2000);
  await expectComposerAtBottom(page);

  // Twelve lines: the box stops at about 8 and scrolls inside, still in the window.
  await box(page).fill(Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n"));
  expect(await box(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await expectComposerAtBottom(page);
  await page.screenshot({ path: info.outputPath("long-history.png") });

  // A phone's on-screen keyboard (interactive-widget=resizes-content) shrinks the window.
  if (info.project.name === "phone") {
    await box(page).focus();
    await page.setViewportSize({ width: 375, height: 420 });
    await expectComposerAtBottom(page);
    await expect(box(page)).toBeInViewport();
    await page.screenshot({ path: info.outputPath("keyboard.png") });
  }
});

test("the server refuses a blank message; a body-less Stop isn't refused as CSRF, a cross-site one is", async ({
  page,
}) => {
  const id = await openSpace(page);
  const blank = await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "  \n " } });
  expect(blank.status()).toBe(400);
  expect(await agentState(page, id)).toBeNull();

  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "wait" } })).ok()).toBe(true);
  await expect.poll(() => agentState(page, id)).toBe("running");
  const evil = await page.request.post(`/api/spaces/${id}/agent/cancel`, {
    headers: { origin: "https://evil.example" },
  });
  expect(evil.status()).toBe(403);
  expect(await agentState(page, id)).toBe("running");
  const bare = await page.request.post(`/api/spaces/${id}/agent/cancel`);
  expect(bare.status()).toBe(204);
  await expect.poll(() => agentState(page, id)).toBe("idle");
});
