import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for task 102. The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

async function space(page: Page) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Tools QA ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  return ((await created.json()) as { id: string }).id;
}
const prompt = (page: Page, id: string, text: string) =>
  page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } });

test("read a file and run a command: one-line rows that expand and collapse by mouse and keyboard, and survive a reload", async ({
  page,
}, info) => {
  const phone = info.project.name === "phone";
  const id = await space(page);
  await page.goto(`/s/${id}`);
  // Asked from the chat, so the rows arrive live.
  const composer = chat(page).getByRole("textbox");
  await composer.fill("read and run");
  await composer.press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("done");

  const tools = chat(page).locator(".ms-chat-rows");
  await expect(tools).toHaveCount(1);
  const rows = tools.locator(".ms-tool > .ms-row");
  await expect(rows).toHaveCount(3);
  // Each row: tool icon, bold name, mono argument.
  for (const [i, name, arg] of [
    [0, "Read", "docs/notes.md"],
    [1, "Bash", "git log --oneline --max-count=20 -- server/src/agents web/src/chat shared/src"],
    [2, "Grep", "TODO"],
  ] as const) {
    await expect(rows.nth(i).locator(".ms-xrow-name")).toHaveText(name);
    await expect(rows.nth(i).locator(".ms-tool-arg")).toHaveText(arg);
    await expect(rows.nth(i).locator(".ms-icon").last()).toBeVisible();
  }
  // Every row is one line, and the long Bash argument is cut off rather than wrapped or clipping the chat.
  const heights = await rows.evaluateAll((els) => els.map((el) => Math.round(el.getBoundingClientRect().height)));
  expect(new Set(heights).size).toBe(1);
  const bashText = rows.nth(1).locator(".ms-row-text");
  const truncated = await bashText.evaluate((el) => ({
    over: el.scrollWidth > el.clientWidth,
    ellipsis: getComputedStyle(el).textOverflow,
    nowrap: getComputedStyle(el).whiteSpace,
  }));
  expect(truncated.nowrap).toBe("nowrap");
  expect(truncated.ellipsis).toBe("ellipsis");
  if (phone) expect(truncated.over).toBe(true);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect(
    await chat(page)
      .locator(".ms-chat-log")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  const column = await chat(page).locator(".ms-chat-column").boundingBox();
  for (const box of await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().toJSON())))
    expect(box.right).toBeLessThanOrEqual((column?.x ?? 0) + (column?.width ?? 0) + 1);
  // The chevron slot is there on wider screens and dropped on a phone.
  const chev = rows.first().locator(".ms-xrow-chev");
  if (phone) await expect(chev).toBeHidden();
  else await expect(chev.locator(".ms-icon")).toBeVisible();
  await page.screenshot({ path: info.outputPath("collapsed.png") });

  // Expand Bash by mouse: its output shows under it; collapse it.
  const bash = chat(page).getByRole("button", { name: /^Bash git log/ });
  await bash.click();
  await expect(bash).toHaveAttribute("aria-expanded", "true");
  const output = chat(page).locator(".ms-xrow-out");
  await expect(output).toHaveCount(1);
  await expect(output).toContainText("ae8c766 first");
  await expect(output).toContainText("c36b16a second");
  // The output starts past the row's slots, inside the column.
  const outBox = await output.boundingBox();
  const nameBox = await rows.nth(1).locator(".ms-xrow-name").boundingBox();
  expect(outBox?.x ?? 0).toBeGreaterThan(column?.x ?? 0);
  expect(outBox?.x ?? 0).toBeLessThanOrEqual((nameBox?.x ?? 0) + 1);
  expect((outBox?.x ?? 0) + (outBox?.width ?? 0)).toBeLessThanOrEqual((column?.x ?? 0) + (column?.width ?? 0) + 1);
  await page.screenshot({ path: info.outputPath("expanded.png") });
  await bash.click();
  await expect(bash).toHaveAttribute("aria-expanded", "false");
  await expect(output).toHaveCount(0);

  // By keyboard: Enter opens Read, Space closes it.
  const read = chat(page).getByRole("button", { name: "Read docs/notes.md" });
  await read.focus();
  await page.keyboard.press("Enter");
  await expect(output).toContainText("# Notes");
  await page.keyboard.press("Space");
  await expect(output).toHaveCount(0);

  // The failed call with no output is marked and has nothing to open.
  await expect(rows.nth(2).locator(".ms-tool-mark.bad")).toHaveText("failed");
  await expect(rows.nth(2).getByRole("button")).toHaveCount(0);

  // A reload rebuilds the same rows, collapsed, and they still open.
  await page.reload();
  await expect(rows).toHaveCount(3);
  await expect(rows.nth(0).locator(".ms-xrow-name")).toHaveText("Read");
  await expect(rows.nth(1).locator(".ms-xrow-name")).toHaveText("Bash");
  await expect(output).toHaveCount(0);
  await read.click();
  await expect(output).toContainText("Hello");
});

test("a call from an agent that gives no tool name shows its title as the name", async ({ page }) => {
  const id = await space(page);
  // The fake agent asks permission for "Run ls" with no tool name in `_meta`; once denied, it's a row.
  expect((await prompt(page, id, "tool")).ok()).toBe(true);
  await page.goto(`/s/${id}`);
  await chat(page).getByRole("button", { name: "Deny" }).click();
  const row = chat(page).locator(".ms-tool > .ms-row");
  await expect(row).toHaveCount(1);
  await expect(row.locator(".ms-xrow-name")).toHaveText("Run ls");
  await expect(row.locator(".ms-tool-arg")).toHaveCount(0);
});
