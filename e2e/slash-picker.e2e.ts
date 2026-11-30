import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const picker = (page: Page) => chat(page).getByRole("listbox", { name: "Commands and skills" });

/** A new space on the fake host with its agent started, open on its Chat tab. Its agent offers /review and /plan. */
async function openSpace(page: Page) {
  const name = `Slash ${Date.now().toString(36)}`;
  const created = await page.request.post("/api/spaces", {
    data: {
      name,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  await box(page).fill("hello");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("echo: hello");
  return name;
}

test("/ lists the agent's commands; typing filters, the arrows pick, Tab inserts and Esc closes", async ({ page }) => {
  await openSpace(page);
  await box(page).fill("/");
  await expect(picker(page).getByRole("option")).toHaveText(["/reviewReview the code", "/planMake a plan"]);
  await expect(picker(page).getByRole("option", { selected: true })).toHaveText(/\/review/);

  await box(page).press("ArrowDown");
  await expect(picker(page).getByRole("option", { selected: true })).toHaveText(/\/plan/);
  await box(page).press("ArrowDown");
  await expect(picker(page).getByRole("option", { selected: true })).toHaveText(/\/review/);

  await box(page).fill("/rev");
  await expect(picker(page).getByRole("option")).toHaveText(["/reviewReview the code"]);
  await box(page).press("Tab");
  await expect(box(page)).toHaveValue("/review ");
  await expect(picker(page)).toBeHidden();
  await expect(box(page)).toBeFocused();

  await box(page).fill("/p");
  await expect(picker(page)).toBeVisible();
  await box(page).press("Escape");
  await expect(picker(page)).toBeHidden();
  await expect(box(page)).toHaveValue("/p");
  // Enter inserts while it's open, then Ctrl-Enter sends.
  await box(page).fill("/pl");
  await box(page).press("Enter");
  await expect(box(page)).toHaveValue("/plan ");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("echo: /plan");

  // Not at the start of the message: no picker.
  await box(page).fill("see /rev");
  await expect(picker(page)).toBeHidden();
});

test("a click on a command inserts it", async ({ page }) => {
  await openSpace(page);
  await box(page).fill("/");
  await picker(page)
    .getByRole("option", { name: /\/plan/ })
    .click();
  await expect(box(page)).toHaveValue("/plan ");
  await expect(box(page)).toBeFocused();
});

test("Restart agent in the space's ⋯ menu loads it again and keeps the chat", async ({ page }, info) => {
  const name = await openSpace(page);
  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Restart agent" }).click();
  const dialog = page.getByRole("dialog", { name: "Restart the agent?" });
  await page.screenshot({ path: info.outputPath("restart.png") });
  await dialog.getByRole("button", { name: "Restart" }).click();
  await expect(dialog).toBeHidden();
  // The chat is kept, and the agent answers again.
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("echo: hello");
  await box(page).fill("again");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText(["echo: hello", "echo: again"]);
});

test("New conversation in the space's ⋯ menu starts the chat empty, and the agent doesn't get the old one", async ({
  page,
}, info) => {
  const name = await openSpace(page);
  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "New conversation" }).click();
  const dialog = page.getByRole("dialog", { name: "Start a new conversation?" });
  await page.screenshot({ path: info.outputPath("new-conversation.png") });
  await dialog.getByRole("button", { name: "New conversation" }).click();
  await expect(dialog).toBeHidden();
  await expect(chat(page).locator(".ms-chat-user, .ms-chat-agent")).toHaveCount(0);

  await box(page).fill("role");
  await box(page).press("Control+Enter");
  // The fresh agent is a new session: it was created, not loaded with the old transcript.
  await expect(chat(page).locator(".ms-chat-user")).toHaveText(["role"]);
  await expect(chat(page).locator(".ms-chat-agent")).toHaveCount(1);
  await page.reload();
  await expect(chat(page).locator(".ms-chat-user")).toHaveText(["role"]);
});
