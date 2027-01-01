import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST, projectsFixture, withHc } from "../playwright.config";

// QA for task 179: typing on a phone keeps the top bar and header up, the page still, and the field on
// the keyboard, on every screen with a text field. The keyboard is simulated as Android Chrome opens it
// under interactive-widget=resizes-content: the window shrinks, then the browser scrolls the field (its
// caret) into view in every box above it, again on each key.
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the fake host and fixture folders of the server playwright.config.ts starts",
);

const PHONE = { width: 390, height: 844 };
/** A 390 x 844 phone with Chrome's bar and a keyboard up. */
const KEYBOARD = { width: 390, height: 430 };
const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });

async function fakeSpace(page: Page, name = unique("Keyboard QA")) {
  const res = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { id: string; name: string };
}

/** Opens the keyboard over the focused `field`, as Chrome does, scrolling the caret into view. */
async function openKeyboard(page: Page, field: Locator) {
  await field.focus();
  await page.setViewportSize(KEYBOARD);
  await scrollCaretIntoView(page);
}

/** What Chrome does on each key: the caret (or the focused field) scrolled into view in every box above it. */
async function scrollCaretIntoView(page: Page) {
  await page.evaluate(() => {
    const sel = getSelection();
    const node = sel?.focusNode;
    const target = (node instanceof Element ? node : node?.parentElement) ?? document.activeElement;
    const focused = document.activeElement;
    (focused instanceof HTMLTextAreaElement || focused instanceof HTMLInputElement ? focused : target)?.scrollIntoView({
      block: "nearest",
    });
  });
}

/** Types `text` line by line (each line's last key pressed singly), Chrome scrolling the caret into view after each key. */
async function type(page: Page, text: string) {
  for (const [i, line] of text.split("\n").entries()) {
    if (i > 0) {
      await page.keyboard.press("Shift+Enter");
      await scrollCaretIntoView(page);
    }
    await page.keyboard.insertText(line.slice(0, -1));
    await page.keyboard.type(line.slice(-1));
    await scrollCaretIntoView(page);
  }
}

/** The top bar is at the window's top, `header` wholly visible, and nothing scrolled the page. */
async function expectStill(page: Page, header: Locator) {
  const bar = await page.locator(".ms-topbar").boundingBox();
  expect(bar?.y).toBe(0);
  await expect(header).toBeInViewport({ ratio: 1 });
  expect(
    await page.evaluate(() => ({
      scrollY,
      offset: visualViewport?.offsetTop ?? 0,
      // No box at all scrolled, other than real scrollers (auto/scroll).
      scrolled: [...document.querySelectorAll("*")]
        .filter((el) => el.scrollTop > 0 && !/auto|scroll/.test(getComputedStyle(el).overflowY))
        .map((el) => el.className),
      taller: document.documentElement.scrollHeight > innerHeight,
    })),
  ).toEqual({ scrollY: 0, offset: 0, scrolled: [], taller: false });
}

/** `el` wholly in the window with its bottom within `gap` px of the window's end (the keyboard's top). */
async function expectOnKeyboard(page: Page, el: Locator, gap = 12) {
  const at = await el.boundingBox();
  const height = page.viewportSize()?.height ?? 0;
  expect(at).not.toBeNull();
  expect(at?.y ?? -1).toBeGreaterThanOrEqual(0);
  expect((at?.y ?? 0) + (at?.height ?? 0)).toBeLessThanOrEqual(height + 0.5);
  expect((at?.y ?? 0) + (at?.height ?? 0)).toBeGreaterThan(height - gap);
}

test.beforeEach(async ({ page }, info) => {
  if (info.title.startsWith("desktop:")) return;
  test.skip(info.project.name !== "phone", "the phone's keyboard");
  await page.setViewportSize(PHONE);
});

test("desktop: the composer is one row (attach, text, chips, send) and grows line by line to about 8", async ({
  page,
}, info) => {
  test.skip(info.project.name !== "laptop", "a desktop window");
  await page.setViewportSize({ width: 1440, height: 900 });
  const space = await fakeSpace(page);
  await page.goto(`/s/${space.id}`);
  // The chips show once the agent has started.
  await box(page).fill("hello");
  await box(page).press("Control+Enter");
  await expect(chat(page).getByRole("button", { name: /^Model/ })).toBeVisible();
  const parts = [
    chat(page).getByRole("button", { name: "Attach files" }),
    box(page),
    chat(page).getByRole("button", { name: /^Permission mode: / }),
    chat(page).getByRole("button", { name: /^Model: / }),
    chat(page).getByRole("button", { name: "Send", exact: true }),
  ];
  const at = await Promise.all(parts.map((p) => p.boundingBox()));
  const one = at[1]?.height ?? 0;
  for (const b of at) expect(Math.abs((b?.y ?? 0) + (b?.height ?? 0) - ((at[1]?.y ?? 0) + one))).toBeLessThan(1.5);
  // Left to right in that order.
  for (let i = 1; i < at.length; i++) expect(at[i]?.x ?? 0).toBeGreaterThan(at[i - 1]?.x ?? 0);
  await page.screenshot({ path: info.outputPath("desktop-one-row.png") });

  await box(page).focus();
  const sizes = [one];
  for (let n = 2; n <= 11; n++) {
    await page.keyboard.press("Shift+Enter");
    await page.keyboard.type(`line ${n}`);
    sizes.push((await box(page).boundingBox())?.height ?? 0);
  }
  const step = (sizes[1] ?? 0) - one;
  expect(step).toBeGreaterThan(10);
  // Each new line adds a line until about 8, then it stops and scrolls inside.
  for (let i = 1; i < 7; i++) expect(Math.abs((sizes[i] ?? 0) - (one + step * i))).toBeLessThan(1.5);
  const lines = ((sizes[10] ?? 0) - one) / step + 1;
  expect(lines).toBeGreaterThan(7);
  expect(lines).toBeLessThan(9.5);
  expect(sizes[10]).toBe(sizes[9]);
  // A long line wraps and grows it too.
  await box(page).fill("");
  await page.keyboard.insertText("word ".repeat(80));
  expect((await box(page).boundingBox())?.height ?? 0).toBeGreaterThan(one + step - 1);
  await page.screenshot({ path: info.outputPath("desktop-grown.png") });
});

test("chat: typing several lines keeps the bar, header and composer put, the log shrinking; nothing moves after a pause or on close", async ({
  page,
}, info) => {
  const space = await fakeSpace(page);
  for (let i = 0; i < 5; i++) {
    await page.request.post(`/api/spaces/${space.id}/agent/prompt`, {
      data: { text: `message ${i}\n${"words that fill the log ".repeat(25)}` },
    });
  }
  await page.goto(`/s/${space.id}`);
  await expect(chat(page).locator(".ms-chat-agent")).toHaveCount(5);
  const header = page.getByRole("heading", { level: 1, name: space.name });
  const composer = chat(page).locator(".ms-composer");
  const log = chat(page).locator(".ms-chat-log");
  const before = await log.evaluate((el) => el.clientHeight);

  await openKeyboard(page, box(page));
  await expect(page.locator(".ms-statusbar")).toBeHidden();
  const heights: number[] = [];
  for (let n = 1; n <= 10; n++) {
    await type(page, `${n > 1 ? "\n" : ""}line ${n} of a message I am typing on my phone`);
    await expectStill(page, header);
    await expectOnKeyboard(page, composer);
    await expect(chat(page).getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
    heights.push(await log.evaluate((el) => el.clientHeight));
    // The log keeps its newest message in sight as it shrinks (from its resize, before the frame is painted).
    await expect.poll(() => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
  }
  expect(heights[0]).toBeLessThan(before);
  // It shrinks as the composer grows, then stops once the composer is at its most.
  expect(heights[6]).toBeLessThan(heights[0] ?? 0);
  expect(heights[9]).toBe(heights[8]);
  await page.screenshot({ path: info.outputPath("chat-typing.png") });

  // A pause: nothing moves later on its own (it used to scroll up again by itself).
  await page.waitForTimeout(1500);
  await expectStill(page, header);
  await expectOnKeyboard(page, composer);

  // The caret back on the first line, the text scrolled inside the box: still nothing else moves.
  await page.keyboard.press("ControlOrMeta+Home");
  await scrollCaretIntoView(page);
  await expectStill(page, header);
  await expectOnKeyboard(page, composer);

  // Closing the keyboard brings the status bar back and the composer sits on it.
  await box(page).blur();
  await page.setViewportSize(PHONE);
  await expect(page.locator(".ms-statusbar")).toBeVisible();
  await expectStill(page, header);
  const bar = await page.locator(".ms-statusbar").boundingBox();
  const comp = await composer.boundingBox();
  expect((comp?.y ?? 0) + (comp?.height ?? 0)).toBeLessThanOrEqual((bar?.y ?? 0) + 0.5);
  await expect(box(page)).toHaveValue(/line 10/);

  // Opening it again works the same.
  await openKeyboard(page, box(page));
  await expect(page.locator(".ms-statusbar")).toBeHidden();
  await expectStill(page, header);
  await expectOnKeyboard(page, composer);
});

test("chat: an empty composer on the keyboard is one row, and sending clears it back to one row", async ({
  page,
}, info) => {
  const space = await fakeSpace(page);
  await page.goto(`/s/${space.id}`);
  const header = page.getByRole("heading", { level: 1, name: space.name });
  await openKeyboard(page, box(page));
  const one = (await box(page).boundingBox())?.height ?? 0;
  const send = await chat(page).getByRole("button", { name: "Send", exact: true }).boundingBox();
  const attach = await chat(page).getByRole("button", { name: "Attach files" }).boundingBox();
  expect(Math.abs(one - (send?.height ?? 0))).toBeLessThan(1);
  expect(attach?.y).toBeCloseTo(send?.y ?? -1, 0);
  await expectOnKeyboard(page, chat(page).locator(".ms-composer"));
  await type(page, "first line\nsecond line\nthird");
  expect((await box(page).boundingBox())?.height ?? 0).toBeGreaterThan(one + 10);
  await page.keyboard.press("Control+Enter");
  await expect(box(page)).toHaveValue("");
  await expect(chat(page).locator(".ms-chat-user").last()).toContainText("third");
  expect(Math.abs(((await box(page).boundingBox())?.height ?? 0) - one)).toBeLessThan(1);
  // On a touch screen a sent message closes the keyboard.
  await expect(box(page)).not.toBeFocused();
  await expectStill(page, header);
  await page.screenshot({ path: info.outputPath("chat-sent.png") });
});

test("Files: editing a long doc and its title keeps the bar and header up, the line you type on in sight", async ({
  page,
}, info) => {
  const repo = join(projectsFixture, unique("kbrepo").replace(" ", "-"));
  mkdirSync(join(repo, "docs"), { recursive: true });
  const paras = Array.from({ length: 40 }, (_, i) => `Paragraph ${i + 1} of a long doc that wraps on a phone.`);
  writeFileSync(join(repo, "docs/Long.md"), `# Long\n\n${paras.join("\n\n")}\n`);
  const res = await page.request.post("/api/spaces", {
    data: { name: unique("Docs QA"), settings: { folder: { kind: "existing", path: repo } } },
  });
  const space = (await res.json()) as { id: string; name: string };
  await page.goto(`/s/${space.id}/files/d/docs/Long`);
  const editor = page.locator(".ms-doc .ProseMirror");
  await expect(editor).toContainText("Paragraph 40");
  const header = page.getByRole("heading", { level: 1, name: space.name });

  // The last paragraph, below the fold.
  await editor.getByText("Paragraph 40").click();
  await page.keyboard.press("End");
  await page.setViewportSize(KEYBOARD);
  await scrollCaretIntoView(page);
  await type(page, " Typed on the phone.\nA new line.");
  await expectStill(page, header);
  const line = editor.getByText("A new line.");
  await expect(line).toBeInViewport({ ratio: 1 });
  await page.waitForTimeout(1000);
  await expectStill(page, header);
  await page.screenshot({ path: info.outputPath("doc-end.png") });

  // A paragraph in the middle.
  await editor.getByText("Paragraph 20", { exact: false }).first().scrollIntoViewIfNeeded();
  await editor.getByText("Paragraph 20", { exact: false }).first().click();
  await scrollCaretIntoView(page);
  await type(page, " mid");
  await expectStill(page, header);
  await expect(editor.getByText(/Paragraph 20.*mid/)).toBeInViewport();

  // The doc's title.
  await page.setViewportSize(PHONE);
  const title = page.getByRole("textbox", { name: "Doc name" });
  await openKeyboard(page, title);
  await type(page, " two");
  await expectStill(page, header);
  await expect(title).toBeInViewport({ ratio: 1 });
  await expect(title).toHaveValue("Long two");
  await page.screenshot({ path: info.outputPath("doc-title.png") });
});

test("the navigator's search on a phone stays up and in sight while typing", async ({ page }, info) => {
  const space = await fakeSpace(page, unique("Needle"));
  await page.goto(`/s/${space.id}`);
  await page.getByRole("button", { name: "Toggle spaces sidebar" }).click();
  const nav = page.getByRole("complementary", { name: "Navigator" });
  await expect(nav).toBeVisible();
  const field = page.getByRole("combobox", { name: "Jump to space" });
  await openKeyboard(page, field);
  await type(page, "Needle");
  await expect(page.locator(".ms-topbar")).toBeInViewport({ ratio: 1 });
  expect((await page.locator(".ms-topbar").boundingBox())?.y).toBe(0);
  await expect(field).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("listbox", { name: "Matching spaces" }).getByRole("option").first()).toBeInViewport();
  expect(await page.evaluate(() => [scrollY, document.documentElement.scrollHeight <= innerHeight])).toEqual([0, true]);
  await page.screenshot({ path: info.outputPath("navigator.png") });
});

test("a dialog's field low in it stays in sight with the dialog's title, while typing", async ({ page }, info) => {
  const space = await fakeSpace(page);
  await page.goto(`/s/${space.id}/tasks`);
  await page.getByRole("button", { name: "New schedule" }).click();
  const dialog = page.getByRole("dialog", { name: "New schedule" });
  await dialog.getByLabel("Name").fill("nightly");
  const field = dialog.getByRole("textbox", { name: "Schedule" });
  await field.fill("");
  await openKeyboard(page, field);
  await type(page, "0 7 * * *");
  // All but a subpixel of it.
  await expect(field).toBeInViewport({ ratio: 0.99 });
  await expect(field).toHaveValue("0 7 * * *");
  expect(await page.evaluate(() => [scrollY, document.documentElement.scrollHeight <= innerHeight])).toEqual([0, true]);
  await page.screenshot({ path: info.outputPath("task-dialog-schedule.png") });

  const prompt = dialog.getByRole("textbox", { name: "Prompt" });
  await prompt.focus();
  await scrollCaretIntoView(page);
  await type(page, "triage\nthe new\nissues\nplease");
  await expect(prompt).toBeInViewport();
  await expect(dialog.getByRole("heading", { name: "New schedule" })).toBeInViewport({ ratio: 1 });
  expect(await page.evaluate(() => scrollY)).toBe(0);
  await page.screenshot({ path: info.outputPath("task-dialog-prompt.png") });
});

test("editing a queued message keeps the bar and header up, and the edit field and composer in sight", async ({
  page,
}, info) => {
  const space = await fakeSpace(page);
  await page.goto(`/s/${space.id}`);
  for (const text of ["wait", "first", "second"]) {
    await box(page).fill(text);
    await box(page).press("Control+Enter");
    await expect(box(page)).toHaveValue("");
  }
  const queue = chat(page).locator(".ms-queue");
  await queue.getByRole("button", { name: /Queued/ }).click();
  await queue.locator(".ms-queue-entries > *").nth(0).getByRole("button", { name: "Edit" }).click();
  const edit = queue.getByRole("textbox", { name: "Edit message" });
  await expect(edit).toBeFocused();
  await page.setViewportSize(KEYBOARD);
  await scrollCaretIntoView(page);
  await type(page, " and more");
  const header = page.getByRole("heading", { level: 1, name: space.name });
  await expectStill(page, header);
  await expect(edit).toBeInViewport({ ratio: 1 });
  await expectOnKeyboard(page, chat(page).locator(".ms-composer"));
  await page.screenshot({ path: info.outputPath("queue-edit.png") });
  await edit.press("Control+Enter");
  await expect(queue.locator(".ms-queue-entries > *").nth(0)).toContainText("first and more");
});

test("a terminal: typing into it keeps the bar and header up and its prompt in sight", async ({ page }, info) => {
  test.skip(!withHc, "needs herdr-core");
  const space = await fakeSpace(page);
  const res = await page.request.post("/api/terminals", { data: { spaceId: space.id, name: "sh", cwd: tmpdir() } });
  expect(res.ok()).toBe(true);
  await page.goto(`/s/${space.id}/terminals`);
  await expect(page.getByTestId("terminal-view")).toHaveAttribute("data-state", "live");
  await page.getByTestId("terminal").click();
  await page.setViewportSize(KEYBOARD);
  await scrollCaretIntoView(page);
  await page.keyboard.type("echo kb179");
  await page.keyboard.press("Enter");
  await scrollCaretIntoView(page);
  await expect
    .poll(async () => (await page.getByTestId("terminal-text").textContent())?.replace(/\s/g, ""))
    .toContain("kb179kb179");
  await expectStill(page, page.getByRole("heading", { level: 1, name: space.name }));
  await expect(page.getByTestId("terminal")).toBeInViewport();
  await page.screenshot({ path: info.outputPath("terminal.png") });
});

test("Admin's CLAUDE.md: typing at the end of a long text keeps the top bar up and the page still", async ({
  page,
}, info) => {
  await page.goto("/admin/instructions");
  const md = page.getByRole("textbox", { name: "CLAUDE.md" });
  await expect(md).toBeVisible();
  const before = await md.inputValue();
  await md.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.setViewportSize(KEYBOARD);
  await scrollCaretIntoView(page);
  await type(page, `${"\n- a rule typed on the phone".repeat(30)}\nthe last line`);
  expect((await page.locator(".ms-topbar").boundingBox())?.y).toBe(0);
  await expect(md).toBeInViewport();
  expect(await page.evaluate(() => [scrollY, document.documentElement.scrollHeight <= innerHeight])).toEqual([0, true]);
  await page.screenshot({ path: info.outputPath("admin-instructions.png") });
  // Put it back as it was.
  await md.fill(before);
});

test("chat: the slash picker opened with the keyboard up shows over the composer, with the bar still up", async ({
  page,
}, info) => {
  const space = await fakeSpace(page);
  await page.goto(`/s/${space.id}`);
  await box(page).fill("hello");
  await box(page).press("Control+Enter");
  await expect(chat(page).getByText("echo: hello")).toBeVisible();
  await openKeyboard(page, box(page));
  await type(page, "/");
  const picker = page.getByRole("listbox");
  await expect(picker).toBeVisible();
  await expect(picker.getByRole("option").first()).toBeInViewport({ ratio: 1 });
  await expectStill(page, page.getByRole("heading", { level: 1, name: space.name }));
  await expectOnKeyboard(page, chat(page).locator(".ms-composer"));
  await page.screenshot({ path: info.outputPath("slash-picker.png") });
});

test("chat: in a very short window (a big keyboard) the bar, header and composer still all show while typing lines", async ({
  page,
}, info) => {
  const space = await fakeSpace(page);
  await page.goto(`/s/${space.id}`);
  await box(page).focus();
  await page.setViewportSize({ width: 390, height: 300 });
  await scrollCaretIntoView(page);
  await type(page, Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join("\n"));
  await expectStill(page, page.getByRole("heading", { level: 1, name: space.name }));
  await expectOnKeyboard(page, chat(page).locator(".ms-composer"));
  await expect(chat(page).getByRole("button", { name: "Send", exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("short-window.png") });
});
