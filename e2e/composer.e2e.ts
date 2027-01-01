import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });

/** A new space on the fake host, open on its Chat tab. Its agent echoes each prompt back, and "wait" waits until cancelled. */
async function openSpace(page: Page) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Composer ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  return id;
}

test("a new space shows just the composer; Ctrl-Enter sends the first message, which starts the agent", async ({
  page,
}) => {
  await openSpace(page);
  await expect(box(page)).toBeVisible();
  await expect(chat(page).locator(".ms-chat-user, .ms-chat-agent, .ms-state")).toHaveCount(0);
  await expect(chat(page).getByRole("button", { name: "Send", exact: true })).toBeDisabled();

  await box(page).fill("   ");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-user")).toHaveCount(0);

  await box(page).fill("first line");
  await box(page).press("Shift+Enter");
  await box(page).pressSequentially("second line");
  await expect(box(page)).toHaveValue("first line\nsecond line");
  await box(page).press("Control+Enter");
  await expect(box(page)).toHaveValue("");
  await expect(chat(page).locator(".ms-chat-user")).toHaveText("first line\nsecond line");
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("echo: first line\nsecond line");
});

test("Enter sends on a desktop and adds a line on a touch screen; Shift-Enter adds a line on both", async ({
  page,
}) => {
  await openSpace(page);
  const touch = await page.evaluate(() => matchMedia("(pointer: coarse)").matches);
  await box(page).fill("hello");
  await box(page).press("Shift+Enter");
  await expect(box(page)).toHaveValue("hello\n");
  await box(page).press("Backspace");
  await box(page).press("Enter");
  if (touch) {
    await expect(box(page)).toHaveValue("hello\n");
    await expect(chat(page).locator(".ms-chat-user")).toHaveCount(0);
  } else {
    await expect(box(page)).toHaveValue("");
    await expect(chat(page).locator(".ms-chat-agent")).toHaveText("echo: hello");
  }
});

test("while the agent works, Stop is beside Send, with text in the box too, and cancels the turn; Send queues", async ({
  page,
}) => {
  await openSpace(page);
  await box(page).fill("wait");
  await box(page).press("Control+Enter");
  const stop = chat(page).getByRole("button", { name: "Stop" });
  await expect(stop).toBeVisible();

  await expect(stop).toHaveText("Stop");
  await box(page).fill("queued");
  await expect(stop).toBeVisible();
  await chat(page).getByRole("button", { name: "Send", exact: true }).click();
  await expect(box(page)).toHaveValue("");
  await expect(chat(page).locator(".ms-chat-user")).toHaveCount(1);

  // With text in the box, Stop stops the turn and leaves the text.
  await box(page).fill("half typed");
  await stop.click();
  await expect(box(page)).toHaveValue("half typed");
  // The cancelled turn ends, and the queued message goes next.
  await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("queued");
  await box(page).fill("");
  await expect(stop).toBeHidden();
  await expect(chat(page).getByRole("button", { name: "Send", exact: true })).toBeDisabled();
});

test("Stop shows in a turn the agent started by itself, and ends it", async ({ page }) => {
  await openSpace(page);
  await box(page).fill("woke");
  await box(page).press("Control+Enter");
  const reply = chat(page).locator(".ms-chat-agent").last();
  await expect(reply).toContainText("still working");
  const stop = chat(page).getByRole("button", { name: "Stop" });
  await stop.click();
  await expect(reply).toContainText("cancelled");
  await expect(stop).toBeHidden();
});

test("the box grows to about 8 lines, then scrolls, and stays at the bottom, on the status bar", async ({
  page,
}, info) => {
  await openSpace(page);
  const lineHeight = await box(page).evaluate((el) => Number.parseFloat(getComputedStyle(el).lineHeight));
  const one = (await box(page).boundingBox())?.height ?? 0;
  await box(page).fill(Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n"));
  const tall = (await box(page).boundingBox())?.height ?? 0;
  expect(tall).toBeGreaterThan(one + 6 * lineHeight);
  expect(tall).toBeLessThan(one + 8 * lineHeight);
  expect(await box(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);

  const frame = await chat(page).locator(".ms-composer").boundingBox();
  const bottom = (await page.locator(".ms-statusbar").boundingBox())?.y ?? 0;
  expect(frame && frame.y + frame.height).toBeLessThanOrEqual(bottom);
  expect(frame && frame.y + frame.height).toBeGreaterThan(bottom - 20);
  await page.screenshot({ path: info.outputPath("composer.png") });
});

test("a sent message shows in the chat at once, before the post returns, and isn't doubled when the stream has it", async ({
  page,
}) => {
  await openSpace(page);
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/agent/prompt", async (route) => {
    await held;
    await route.continue();
  });
  await box(page).fill("right away");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-user")).toHaveText("right away");
  await expect(chat(page).locator(".ms-chat-pending")).toHaveAttribute("aria-busy", "true");
  await expect(chat(page).locator(".ms-chat-agent")).toHaveCount(0);
  release();
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("echo: right away");
  await expect(chat(page).locator(".ms-chat-user")).toHaveCount(1);
  await expect(chat(page).locator(".ms-chat-pending")).toHaveCount(0);
});

test("a message sent while the agent works shows in the queue at once, and is the queue's entry once it's there", async ({
  page,
}) => {
  await openSpace(page);
  await box(page).fill("wait");
  await box(page).press("Control+Enter");
  await expect(chat(page).getByRole("button", { name: "Stop" })).toBeVisible();

  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route("**/agent/prompt", async (route) => {
    await held;
    await route.continue();
  });
  await box(page).fill("second");
  await box(page).press("Control+Enter");
  await expect(chat(page).getByText("Queued")).toBeVisible();
  await chat(page).getByText("Queued").click();
  await expect(chat(page).getByText("sending…")).toBeVisible();
  release();
  await expect(chat(page).getByText("sending…")).toHaveCount(0);
  await expect(chat(page).locator(".ms-queue-text")).toHaveCount(1);
  await expect(chat(page).locator(".ms-queue-text")).toHaveText("“second”");
});

test("a message that fails to send shows as failed in the chat with its text back in the box, and Retry sends it", async ({
  page,
}) => {
  await openSpace(page);
  await page.route("**/agent/prompt", (route) => route.fulfill({ status: 500, json: { error: "no route to agent" } }));
  await box(page).fill("try me");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-user")).toHaveText("try me");
  await expect(chat(page).getByRole("alert").filter({ hasText: "wasn’t sent" })).toContainText("Details");
  await expect(chat(page).getByText("no route to agent")).toBeHidden();
  await chat(page).getByText("Details").click();
  await expect(chat(page).getByText("no route to agent")).toBeVisible();
  await expect(box(page)).toHaveValue("try me");

  await page.unroute("**/agent/prompt");
  await chat(page).getByRole("button", { name: "Retry" }).click();
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("echo: try me");
  await expect(chat(page).locator(".ms-chat-user")).toHaveCount(1);
  await expect(chat(page).getByText("wasn’t sent")).toHaveCount(0);
});

test("an unsent message stays in its space's box when you switch spaces, reload, and is gone once sent", async ({
  page,
}) => {
  const first = await openSpace(page);
  await box(page).fill("half a thought");
  const second = await openSpace(page);
  await expect(box(page)).toHaveValue("");
  await box(page).fill("another one");

  await page.goto(`/s/${first}`);
  await expect(box(page)).toHaveValue("half a thought");
  await page.reload();
  await expect(box(page)).toHaveValue("half a thought");
  await page.goto(`/s/${second}`);
  await expect(box(page)).toHaveValue("another one");

  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("echo: another one");
  await page.reload();
  await expect(box(page)).toHaveValue("");
  await page.goto(`/s/${first}`);
  await expect(box(page)).toHaveValue("half a thought");
});

test("typing a draft and switching straight away still keeps it", async ({ page }) => {
  const first = await openSpace(page);
  await box(page).pressSequentially("quick");
  await openSpace(page);
  await page.goto(`/s/${first}`);
  await expect(box(page)).toHaveValue("quick");
});

test("wrapped or multi-line text takes the full width, the buttons under it; short text stays one row", async ({
  page,
}) => {
  await openSpace(page);
  const row = chat(page).locator(".ms-message-box-row");
  const send = chat(page).getByRole("button", { name: "Send", exact: true });
  await box(page).fill("short");
  await expect(row).not.toHaveAttribute("data-multi");
  const one = (await box(page).boundingBox())?.y ?? 0;
  expect(Math.abs(((await send.boundingBox())?.y ?? 0) - one)).toBeLessThan(40);

  await box(page).fill("a long line of words that wraps. ".repeat(12));
  await expect(row).toHaveAttribute("data-multi", "true");
  const text = await box(page).boundingBox();
  const sendBox = await send.boundingBox();
  const rowBox = await row.boundingBox();
  expect(text && sendBox && rowBox).toBeTruthy();
  // The text spans the row; Send sits under it at the end.
  expect(text?.width ?? 0).toBeGreaterThan((rowBox?.width ?? 0) - 4);
  expect(sendBox?.y ?? 0).toBeGreaterThan((text?.y ?? 0) + (text?.height ?? 0) - 2);

  await box(page).fill("");
  await expect(row).not.toHaveAttribute("data-multi");
});
