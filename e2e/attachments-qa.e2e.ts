import { mkdtempSync, readdirSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_HOST } from "../playwright.config";

// QA for task 107. The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const chips = (page: Page) => chat(page).locator(".ms-composer").getByRole("list", { name: "Attached" });
const sentFiles = (page: Page) => chat(page).locator(".ms-chat-user").last().getByRole("listitem");
const send = (page: Page) => chat(page).getByRole("button", { name: "Send", exact: true });
const lastReply = (page: Page) => chat(page).locator(".ms-chat-agent").last();

async function openSpace(page: Page) {
  const folder = mkdtempSync(join(tmpdir(), "meatspace-attach-qa-"));
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `AttachQA ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: folder } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  return folder;
}

const pick = (page: Page, files: { name: string; text: string; mimeType?: string }[]) =>
  chat(page)
    .locator("input[type=file]")
    .setInputFiles(
      files.map((f) => ({ name: f.name, mimeType: f.mimeType ?? "text/plain", buffer: Buffer.from(f.text) })),
    );

/** Reads each sent file through the agent, as `cat <path>`. */
async function agentReads(page: Page, expected: string[]) {
  const paths = await sentFiles(page).evaluateAll((lis) => lis.map((li) => li.getAttribute("title") ?? ""));
  expect(paths).toHaveLength(expected.length);
  for (const [i, path] of paths.entries()) {
    await box(page).fill(`cat ${path}`);
    await box(page).press("Control+Enter");
    await expect(lastReply(page)).toHaveText(expected[i] as string);
  }
  return paths;
}

test("two files of one name, and names with folders, spaces and accents: each saved apart, and the agent reads each", async ({
  page,
}, info) => {
  const folder = await openSpace(page);
  await pick(page, [
    { name: "notes.txt", text: "first" },
    { name: "my notes (1) é.txt", text: "spaced" },
  ]);
  await pick(page, [{ name: "notes.txt", text: "second" }]);
  await expect(chips(page).getByRole("listitem")).toHaveText(["notes.txt", "my notes (1) é.txt", "notes.txt"]);
  await expect(chips(page).locator("[data-saving]")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("chips.png") });
  await box(page).fill("three files");
  await box(page).press("Control+Enter");
  await expect(sentFiles(page)).toHaveCount(3);
  await page.screenshot({ path: info.outputPath("sent.png") });
  const paths = await agentReads(page, ["first", "spaced", "second"]);
  expect(new Set(paths).size).toBe(3);
  // Saved in Meatspace's own folder, not in the space's folder (often a git repo).
  for (const p of paths) {
    expect(p).toMatch(/\/\.meatspace\/attachments\/[^/]+\/[^/]+$/);
    expect(p.startsWith(`${folder}/`)).toBe(false);
  }

  // After a reload, the sent message still has its file lines.
  await page.reload();
  await expect(chat(page).locator(".ms-chat-user").first().getByRole("listitem")).toHaveCount(3);
});

test("a name with a path in it stays in the attachments folder", async ({ page }) => {
  await openSpace(page);
  const id = new URL(page.url()).pathname.split("/").at(-1) as string;
  const res = await page.request.post(`/api/spaces/${id}/attachments`, {
    data: { name: "../../escape.txt", data: Buffer.from("x").toString("base64") },
  });
  expect(res.status()).toBe(201);
  const { path } = (await res.json()) as { path: string };
  expect(path).toMatch(/\/\.meatspace\/attachments\/[^/]+\/escape\.txt$/);
});

test("a chip removed while it uploads stays gone, and Send waits for uploads", async ({ page }) => {
  await openSpace(page);
  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  await page.route("**/attachments", async (route) => {
    await held;
    await route.continue();
  });
  await pick(page, [{ name: "slow.txt", text: "slow" }]);
  await expect(chips(page).locator("[data-saving]")).toHaveCount(1);
  await box(page).fill("text");
  await expect(send(page)).toBeDisabled();
  await chips(page).getByRole("button", { name: "Remove slow.txt" }).click();
  await expect(chips(page)).toHaveCount(0);
  await expect(send(page)).toBeEnabled();
  release();
  await page.waitForTimeout(500);
  await expect(chips(page)).toHaveCount(0);
  await send(page).click();
  await expect(chat(page).locator(".ms-chat-user")).toHaveText(["text"]);
  await expect(sentFiles(page)).toHaveCount(0);
});

test("an upload that fails drops its chip and says why; a file over 30MB isn't attached", async ({ page }, info) => {
  await openSpace(page);
  await page.route("**/attachments", (route) =>
    route.fulfill({ status: 500, contentType: "application/json", body: JSON.stringify({ error: "disk full" }) }),
  );
  await pick(page, [{ name: "bad.txt", text: "bad" }]);
  await expect(chat(page).getByRole("alert")).toContainText("bad.txt");
  await expect(chips(page)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("failed.png") });
  await page.unroute("**/attachments");

  // A sparse file by its path: a 31MB buffer sent to the browser crashed it.
  const big = join(mkdtempSync(join(tmpdir(), "big-")), "big.bin");
  writeFileSync(big, "");
  truncateSync(big, 31 * 1024 * 1024);
  await chat(page).locator("input[type=file]").setInputFiles(big);
  await expect(chat(page).getByRole("alert")).toContainText("big.bin");
  await expect(chat(page).getByRole("alert")).toContainText("30MB");
  await expect(chips(page)).toHaveCount(0);
});

test("a drop on the message box attaches; and a pasted text stays text", async ({ page }) => {
  await openSpace(page);
  await box(page).evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File(["dropped"], "dropped.txt", { type: "text/plain" }));
    el.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }));
    el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
  });
  await expect(chips(page).getByRole("listitem")).toHaveText(["dropped.txt"]);

  await box(page).focus();
  await box(page).evaluate((el) => {
    const data = new DataTransfer();
    data.setData("text/plain", "pasted words");
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await expect(chips(page).getByRole("listitem")).toHaveCount(1);
  await expect(chat(page).getByRole("alert")).toHaveCount(0);

  await box(page).fill("go");
  await box(page).press("Control+Enter");
  await expect(sentFiles(page)).toHaveText(["dropped.txt"]);
  await agentReads(page, ["dropped"]);
});
