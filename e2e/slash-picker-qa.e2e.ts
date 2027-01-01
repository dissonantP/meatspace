import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for task 106. The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const picker = (page: Page) => chat(page).getByRole("listbox", { name: "Commands and skills" });
const options = (page: Page) => picker(page).getByRole("option");
const replies = (page: Page) => chat(page).locator(".ms-chat-agent");

async function newSpace(page: Page, settings: Record<string, unknown> = {}) {
  const name = `SlashQA ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
  const created = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER }, ...settings } },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  return { id, name };
}

async function say(page: Page, text: string, reply: string | RegExp) {
  await box(page).fill(text);
  await box(page).press("Control+Enter");
  await expect(replies(page).last()).toHaveText(reply);
}

const newConversation = async (page: Page, name: string) => {
  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "New conversation" }).click();
  const dialog = page.getByRole("dialog", { name: "Start a new conversation?" });
  await dialog.getByRole("button", { name: "New conversation" }).click();
  await expect(dialog).toBeHidden();
};

test("the picker: case-insensitive and substring matches, ArrowUp wraps, no matches shows none and sends as typed, Shift-Enter adds a line", async ({
  page,
}, info) => {
  await newSpace(page);
  await say(page, "hello", "echo: hello");

  await box(page).fill("/");
  await expect(options(page)).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("picker.png") });
  await box(page).press("ArrowUp");
  await expect(picker(page).getByRole("option", { selected: true })).toHaveText(/\/plan/);

  await box(page).fill("/REV");
  await expect(options(page)).toHaveText([/\/review/]);
  await box(page).fill("/lan");
  await expect(options(page)).toHaveText([/\/plan/]);
  await box(page).press("Enter");
  await expect(box(page)).toHaveValue("/plan ");
  // Once something follows the command, the picker is gone.
  await expect(picker(page)).toBeHidden();

  await box(page).fill("/zzz");
  await expect(picker(page)).toBeHidden();
  await box(page).press("Control+Enter");
  await expect(replies(page).last()).toHaveText("echo: /zzz");

  await box(page).fill("/zz");
  await box(page).press("Shift+Enter");
  await expect(box(page)).toHaveValue("/zz\n");
  await expect(picker(page)).toBeHidden();
});

test("Esc closes only the picker: the space stays open, and typing again reopens it", async ({ page }) => {
  const { id } = await newSpace(page);
  await say(page, "hello", "echo: hello");
  await box(page).fill("/");
  await expect(picker(page)).toBeVisible();
  await box(page).press("Escape");
  await expect(picker(page)).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${id}`));
  await expect(box(page)).toBeVisible();
  await box(page).press("p");
  await expect(options(page)).toHaveText([/\/plan/]);
});

test("the picker follows the agent's commands: a new one shows, and they're there after a reload", async ({ page }) => {
  await newSpace(page);
  await say(page, "more commands", /.*/);
  await box(page).fill("/ex");
  await expect(options(page)).toHaveText([/\/extra/]);
  await page.reload();
  await box(page).fill("/");
  await expect(options(page).first()).toBeVisible();
  await expect(options(page)).not.toHaveCount(0);
});

test("New conversation: cancel keeps the chat; after it the picker, mode and model carry on, and a second reload has only the new chat", async ({
  page,
}) => {
  const { name } = await newSpace(page, { permissionMode: "default" });
  await say(page, "hello", "echo: hello");
  await chat(page).getByRole("button", { name: "Model: default" }).click();
  await page.getByRole("menu", { name: "Model" }).getByRole("menuitemradio", { name: "sonnet" }).click();
  await expect(chat(page).getByRole("button", { name: "Model: sonnet" })).toBeVisible();

  // Cancel leaves everything as it was.
  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "New conversation" }).click();
  const dialog = page.getByRole("dialog", { name: "Start a new conversation?" });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(replies(page)).toHaveText(["echo: hello"]);

  await newConversation(page, name);
  await expect(chat(page).locator(".ms-chat-user, .ms-chat-agent")).toHaveCount(0);
  await box(page).fill("/");
  await expect(options(page)).toHaveCount(2);
  await box(page).press("Escape");
  await expect(chat(page).getByRole("button", { name: "Model: sonnet" })).toBeVisible();
  await expect(chat(page).getByRole("button", { name: "Permission mode: default" })).toBeVisible();
  await say(page, "role", /"model":"sonnet"/);
  await expect(chat(page).locator(".ms-chat-user")).toHaveText(["role"]);
  await page.reload();
  await expect(chat(page).locator(".ms-chat-user")).toHaveText(["role"]);
  await expect(replies(page)).toHaveCount(1);
});

test("New conversation while the agent works and a message waits: the turn stops, the waiting message goes to the new agent", async ({
  page,
}, info) => {
  const { name } = await newSpace(page);
  await say(page, "hello", "echo: hello");
  await box(page).fill("wait");
  await box(page).press("Control+Enter");
  await expect(chat(page).getByRole("button", { name: "Stop" })).toBeVisible();
  await box(page).fill("queued one");
  await box(page).press("Control+Enter");

  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "New conversation" }).click();
  const dialog = page.getByRole("dialog", { name: "Start a new conversation?" });
  await expect(dialog).toContainText("Its current turn stops.");
  await page.screenshot({ path: info.outputPath("new-conversation-working.png") });
  await dialog.getByRole("button", { name: "New conversation" }).click();
  await expect(dialog).toBeHidden();
  // The old chat is gone; the message that waited is the new conversation's first.
  await expect(chat(page).locator(".ms-chat-user")).toHaveText(["queued one"]);
  await expect(replies(page)).toHaveText(["echo: queued one"]);
  await expect(chat(page).getByRole("button", { name: "Send", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("after-new-conversation.png") });
});

test("a space with no agent has no New conversation", async ({ page }) => {
  const { name } = await newSpace(page);
  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await expect(page.getByRole("menuitem", { name: "New subspace" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "New conversation" })).toHaveCount(0);
});
