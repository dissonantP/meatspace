import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

test("tool calls are one-line rows that expand to their output, and a long argument stays on one line", async ({
  page,
}, info) => {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Tools ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  // The fake agent answers this with a Read, a Bash and a failed Grep call, reported the way the Claude adapter does.
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "read and run" } })).ok()).toBe(
    true,
  );
  await page.goto(`/s/${id}`);

  const read = chat(page).getByRole("button", { name: "Read docs/notes.md" });
  const bash = chat(page).getByRole("button", { name: /^Bash git log/ });
  await expect(read).toBeVisible();
  await expect(bash).toBeVisible();
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("done");

  // One row each, as tall as every other row; the long command is cut off with an ellipsis.
  const rows = chat(page).locator(".ms-tool .ms-row");
  const heights = await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height));
  const rowH = await rows
    .first()
    .evaluate((el) => el.querySelector(":scope > .ms-icon")?.getBoundingClientRect().height);
  expect(heights).toEqual([rowH, rowH, rowH]);
  // A failed call with no output is marked and opens nothing.
  const grep = rows.nth(2);
  await expect(grep).toContainText("Grep TODO");
  await expect(grep.locator(".ms-tool-mark.bad")).toHaveText("failed");
  await expect(grep.getByRole("button")).toHaveCount(0);
  const text = rows.nth(1).locator(".ms-row-text");
  const column = await chat(page).locator(".ms-chat-column").boundingBox();
  const box = await text.boundingBox();
  expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual((column?.x ?? 0) + (column?.width ?? 0) + 1);
  if (info.project.name === "phone") expect(await text.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(
    await chat(page)
      .locator(".ms-chat-log")
      .evaluate((el) => el.scrollWidth <= el.clientWidth),
  ).toBe(true);
  await page.screenshot({ path: info.outputPath("collapsed.png") });

  // Expanding shows the output; collapsing hides it again.
  await expect(read).toHaveAttribute("aria-expanded", "false");
  await read.click();
  await expect(read).toHaveAttribute("aria-expanded", "true");
  const output = chat(page).locator(".ms-xrow-out");
  await expect(output).toContainText("# Notes");
  await page.screenshot({ path: info.outputPath("expanded.png") });
  await read.click();
  await expect(output).toHaveCount(0);
});
