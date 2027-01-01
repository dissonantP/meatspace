import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const chips = (page: Page) => chat(page).getByRole("list", { name: "Attached" }).last();

/** A new space on the fake host whose folder is a new temp folder, open on its Chat tab. */
async function openSpace(page: Page) {
  const folder = mkdtempSync(join(tmpdir(), "meatspace-attach-"));
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Attach ${Date.now().toString(36)}`,
      settings: {
        host: FAKE_HOST,
        folder: { kind: "existing", path: folder },
      },
    },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  return folder;
}

/** Pastes an image into the message box, as a screenshot from the clipboard would. */
const pasteImage = (page: Page) =>
  box(page).evaluate((el) => {
    const data = new DataTransfer();
    data.items.add(new File([new Uint8Array([137, 80, 78, 71])], "image.png", { type: "image/png" }));
    el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  });

/** Drops a PDF on the chat's log. */
const dropPdf = (page: Page) =>
  chat(page)
    .locator(".ms-chat-log")
    .evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(["%PDF-1.4 the report"], "report.pdf", { type: "application/pdf" }));
      el.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    });

test("files from the paperclip, a paste and a drop are chips; one removed, the message has a line for each of the others, which the agent reads", async ({
  page,
}, info) => {
  await openSpace(page);
  await chat(page)
    .locator("input[type=file]")
    .setInputFiles({
      name: "notes.txt",
      mimeType: "text/plain",
      buffer: Buffer.from("the notes"),
    });
  await pasteImage(page);
  await dropPdf(page);
  await expect(chips(page).getByRole("listitem")).toHaveText(["notes.txt", "image.png", "report.pdf"]);
  // Each is saved as soon as it's attached.
  await expect(chips(page).locator("[data-saving]")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("chips.png") });

  await chips(page).getByRole("button", { name: "Remove image.png" }).click();
  await expect(chips(page).getByRole("listitem")).toHaveText(["notes.txt", "report.pdf"]);

  await box(page).fill("Read these");
  await box(page).press("Control+Enter");
  const sent = chat(page).locator(".ms-chat-user").first();
  await expect(sent.locator(".ms-chat-said")).toHaveText("Read these");
  await expect(sent.getByRole("listitem")).toHaveText(["notes.txt", "report.pdf"]);
  await expect(chat(page).getByRole("list", { name: "Attached" })).toHaveCount(1);
  await page.screenshot({ path: info.outputPath("sent.png") });

  // The agent got each file's path, and can read it.
  const paths = await sent.getByRole("listitem").evaluateAll((lis) => lis.map((li) => li.getAttribute("title")));
  expect(paths[0]).toMatch(/\/\.meatspace\/attachments\/[^/]+\/notes\.txt$/);
  for (const [path, text] of [
    [paths[0], "the notes"],
    [paths[1], "%PDF-1.4 the report"],
  ]) {
    await box(page).fill(`cat ${path}`);
    await box(page).press("Control+Enter");
    await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText(text as string);
  }
});

test("a message can be just attachments", async ({ page }) => {
  await openSpace(page);
  const send = chat(page).getByRole("button", { name: "Send", exact: true });
  await expect(send).toBeDisabled();
  await pasteImage(page);
  await expect(chips(page).locator("[data-saving]")).toHaveCount(0);
  await send.click();
  const sent = chat(page).locator(".ms-chat-user");
  await expect(sent.getByRole("listitem")).toHaveText(["image.png"]);
  await expect(sent.locator(".ms-chat-said")).toHaveCount(0);
});

/** A real PNG (a 2×2 red square), which a browser can decode. */
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEklEQVR4nGP8z8DwnwEJMGFxAQBDuAIH2qKGdgAAAABJRU5ErkJggg==",
  "base64",
);

test("an attached image is a thumbnail that opens full size; paths the agent writes and images it read open the same pop-up", async ({
  page,
}, info) => {
  const folder = await openSpace(page);
  mkdirSync(join(folder, "pics"));
  writeFileSync(join(folder, "pics/red.png"), PNG);
  await chat(page).locator("input[type=file]").setInputFiles({ name: "red.png", mimeType: "image/png", buffer: PNG });
  await expect(chips(page).locator("[data-saving]")).toHaveCount(0);
  await box(page).fill("look");
  await box(page).press("Control+Enter");

  const thumb = chat(page).locator(".ms-chat-user .ms-thumb");
  await expect(thumb).toHaveCount(1);
  await expect(thumb.locator("img")).toHaveJSProperty("complete", true);
  await page.screenshot({ path: info.outputPath("thumb.png") });

  const lightbox = page.locator("dialog.ms-lightbox");
  await thumb.click();
  await expect(lightbox.locator("img")).toBeVisible();
  await expect(lightbox.locator("img")).toHaveJSProperty("naturalWidth", 2);
  await page.screenshot({ path: info.outputPath("lightbox.png") });
  // A tap outside the image, and Esc, close it.
  await page.mouse.click(5, 5);
  await expect(lightbox).toHaveCount(0);
  await thumb.click();
  await page.keyboard.press("Escape");
  await expect(lightbox).toHaveCount(0);

  // The agent's text: a path in backticks and one in plain text, both from the space's folder, open it.
  await box(page).fill("see `pics/red.png` and ./pics/red.png");
  await box(page).press("Control+Enter");
  const links = chat(page).locator(".ms-chat-agent").last().locator("button.ms-imagelink");
  await expect(links).toHaveCount(2);
  await links.first().click();
  await expect(lightbox.locator("img")).toHaveJSProperty("naturalWidth", 2);
  await page.keyboard.press("Escape");

  // A path that isn't there opens the pop-up with a quiet note; one outside the folder isn't a link.
  await box(page).fill("also nothing.png and /etc/x.png");
  await box(page).press("Control+Enter");
  const agent = chat(page).locator(".ms-chat-agent").last();
  await expect(agent).toContainText("/etc/x.png");
  await expect(agent.locator("button.ms-imagelink")).toHaveCount(1);
  await agent.locator("button.ms-imagelink").click();
  await expect(lightbox).toContainText("couldn't be shown");
  await page.keyboard.press("Escape");

  // An image the agent read has a button on its row.
  await box(page).fill("read image pics/red.png");
  await box(page).press("Control+Enter");
  await chat(page).getByRole("button", { name: "Open red.png" }).last().click();
  await expect(lightbox.locator("img")).toHaveJSProperty("naturalWidth", 2);
});

test("the row of an image the agent read shows the picture it was given once the file is deleted, after a reload too", async ({
  page,
}, info) => {
  const file = join(await openSpace(page), "shot.png");
  writeFileSync(file, PNG);
  await box(page).fill(`read image ${file}`);
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("done");
  rmSync(file);
  await page.reload();
  await chat(page).getByRole("button", { name: "Open shot.png" }).click();
  const lightbox = page.locator("dialog.ms-lightbox");
  await expect(lightbox.locator("img")).toHaveJSProperty("naturalWidth", 2);
  await page.screenshot({ path: info.outputPath("read-deleted.png") });
});
