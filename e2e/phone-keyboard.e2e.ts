import { expect, type Locator, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Task 179. Playwright can't open a phone's keyboard, so it's simulated as Android Chrome does it under
// interactive-widget=resizes-content: the window shrinks, then the browser scrolls the field into view in
// every box above it. That scroll is what took the top bar off the screen.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const KEYBOARD_OPEN = { width: 375, height: 300 };
const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const send = (page: Page) => chat(page).getByRole("button", { name: "Send", exact: true });

async function openSpace(page: Page) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Keyboard ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  return id;
}

/** Focuses `field`, opens the keyboard over it and types, as a phone does. */
async function typeWithKeyboard(page: Page, field: Locator, text: string) {
  await field.focus();
  await page.setViewportSize(KEYBOARD_OPEN);
  await field.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await field.pressSequentially(text);
  await field.evaluate((el) => el.scrollIntoView({ block: "end" }));
}

/** `el` sits wholly in the window, its top `top` px down at most and its bottom `bottom` px from the end at most. */
async function expectPinned(page: Page, el: Locator, { top, bottom }: { top?: number; bottom?: number }) {
  const at = await el.boundingBox();
  const height = page.viewportSize()?.height ?? 0;
  expect(at).not.toBeNull();
  if (!at) return;
  expect(at.y).toBeGreaterThanOrEqual(0);
  expect(at.y + at.height).toBeLessThanOrEqual(height + 0.5);
  if (top !== undefined) expect(at.y).toBeLessThanOrEqual(top);
  if (bottom !== undefined) expect(at.y + at.height).toBeGreaterThan(height - bottom);
}

test("typing in the chat on a phone keeps the top bar and space header up and the composer on the keyboard", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "phone", "the phone's keyboard");
  const id = await openSpace(page);
  for (let i = 0; i < 4; i++) {
    const res = await page.request.post(`/api/spaces/${id}/agent/prompt`, {
      data: { text: `message ${i}\n${"words that fill the log ".repeat(20)}` },
    });
    expect(res.ok()).toBe(true);
  }
  await page.reload();
  await expect(chat(page).locator(".ms-chat-agent")).toHaveCount(4);
  const log = chat(page).locator(".ms-chat-log");

  await typeWithKeyboard(page, box(page), "hello there, a message long enough to wrap onto a second line");
  await expectPinned(page, page.locator(".ms-topbar"), { top: 0 });
  await expectPinned(page, page.getByRole("heading", { level: 1 }), {});
  await expectPinned(page, chat(page).locator(".ms-composer"), { bottom: 20 });
  // The status bar steps aside, so the composer sits right on the keyboard.
  await expect(page.locator(".ms-statusbar")).toBeHidden();
  // The page never scrolled; the log shrank and still shows its newest message.
  expect(await page.evaluate(() => [scrollY, visualViewport?.offsetTop])).toEqual([0, 0]);
  await expect(chat(page).locator(".ms-chat-agent").last()).toBeInViewport();
  expect(await log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(1);
  await page.screenshot({ path: info.outputPath("keyboard-open.png") });

  // Closing the keyboard brings the status bar back.
  await box(page).blur();
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.locator(".ms-statusbar")).toBeVisible();
});

test("the composer is one row that grows line by line to about 8 lines", async ({ page }, info) => {
  await openSpace(page);
  const row = chat(page).locator(".ms-message-box-row");
  const attach = chat(page).getByRole("button", { name: "Attach files" });
  const send = chat(page).getByRole("button", { name: "Send", exact: true });
  const heightOf = async (el: Locator) => (await el.boundingBox())?.height ?? 0;

  // Empty: the paperclip, the text and Send on one line, the text as tall as the buttons.
  const one = await heightOf(box(page));
  expect(Math.abs(one - (await heightOf(send)))).toBeLessThan(1);
  const [a, t, s] = await Promise.all([attach, box(page), send].map((el) => el.boundingBox()));
  expect(a?.y).toBeCloseTo(t?.y ?? -1, 0);
  expect(s?.y).toBeCloseTo(t?.y ?? -1, 0);
  expect(await heightOf(row)).toBeLessThan(one + 1);
  await page.screenshot({ path: info.outputPath("one-row.png") });

  // Each line adds one line's height; with several lines the buttons move to a row under the text (task 229).
  await box(page).fill("one\ntwo");
  const two = await heightOf(box(page));
  await box(page).fill("one\ntwo\nthree");
  const three = await heightOf(box(page));
  expect(two).toBeGreaterThan(one);
  expect(Math.abs(three - two - (two - one))).toBeLessThan(1);
  const [tb, sb] = await Promise.all([box(page), send].map((el) => el.boundingBox()));
  expect(sb?.y ?? 0).toBeGreaterThanOrEqual((tb?.y ?? 0) + (tb?.height ?? 0) - 1);

  // Past about 8 lines it stops and scrolls inside.
  await box(page).fill(Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join("\n"));
  const lines = ((await heightOf(box(page))) - one) / (two - one) + 1;
  expect(lines).toBeGreaterThan(7);
  expect(lines).toBeLessThan(9.5);
  expect(await box(page).evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  await page.screenshot({ path: info.outputPath("eight-lines.png") });
});

test("a full-screen dialog's field on a phone keeps the dialog's title up while typing", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "the phone's keyboard");
  await page.goto("/");
  await page.getByRole("banner").getByRole("button", { name: "New space", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New space" });
  await typeWithKeyboard(page, dialog.getByRole("textbox", { name: "Name" }), "typed on a phone");
  await expectPinned(page, dialog.getByRole("heading", { name: "New space" }), {});
  await expect(dialog.getByRole("textbox", { name: "Name" })).toBeInViewport();
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.screenshot({ path: info.outputPath("dialog.png") });
});

test("an open queue gives way with the keyboard up, so the composer stays on it", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "the phone's keyboard");
  await openSpace(page);
  for (const text of ["wait", "first", "second", "third"]) {
    await box(page).fill(text);
    await box(page).press("Control+Enter");
    await expect(box(page)).toHaveValue("");
  }
  await chat(page)
    .locator(".ms-queue")
    .getByRole("button", { name: /Queued/ })
    .click();
  await expect(chat(page).locator(".ms-queue-entries > *")).toHaveCount(3);

  await typeWithKeyboard(page, box(page), "and one more");
  await expectPinned(page, page.locator(".ms-topbar"), { top: 0 });
  await expectPinned(page, chat(page).locator(".ms-composer .ms-message-box"), { bottom: 20 });
  await expect(chat(page).getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("queue-open.png") });
});

test("on a phone the chips are bare icons and the placeholder is short, leaving the text the room", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "phone", "a phone's width");
  await openSpace(page);
  await box(page).fill("hello");
  await box(page).press("Control+Enter");
  await expect(chat(page).getByRole("button", { name: /^Model/ })).toBeVisible();
  // The chips are bare icon slots, their choices in their names.
  const chips = [
    chat(page).getByRole("button", { name: /^Permission mode: / }),
    chat(page).getByRole("button", { name: /^Model: / }),
  ];
  for (const chip of chips) {
    await expect(chip).toHaveText("");
    const width = (await chip.boundingBox())?.width ?? 0;
    expect(Math.abs(width - ((await send(page).boundingBox())?.width ?? 0))).toBeLessThan(1);
  }
  await expect(box(page)).toHaveAttribute("placeholder", "Message");
  await page.screenshot({ path: info.outputPath("phone-row.png") });
});

test("one tap on Send with the keyboard up sends, and the keyboard closes", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "the phone's keyboard");
  await openSpace(page);
  await typeWithKeyboard(page, box(page), "sent with one tap");
  const at = await send(page).boundingBox();
  expect(at).not.toBeNull();
  await page.touchscreen.tap((at?.x ?? 0) + (at?.width ?? 0) / 2, (at?.y ?? 0) + (at?.height ?? 0) / 2);
  await expect(box(page)).toHaveValue("");
  await expect(chat(page).getByText("sent with one tap")).toBeVisible();
  await expect(box(page)).not.toBeFocused();
});

test("other buttons in the message box keep the keyboard up on a phone", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "the phone's keyboard");
  await openSpace(page);
  await typeWithKeyboard(page, box(page), "still typing");
  const attach = chat(page).getByRole("button", { name: "Attach files" });
  const at = await attach.boundingBox();
  expect(at).not.toBeNull();
  await page.touchscreen.tap((at?.x ?? 0) + (at?.width ?? 0) / 2, (at?.y ?? 0) + (at?.height ?? 0) / 2);
  await expect(box(page)).toBeFocused();
});
