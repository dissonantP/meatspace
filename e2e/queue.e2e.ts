import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const queued = (page: Page) => chat(page).locator(".ms-queue");

/** A new space on the fake host, under `parentId` if given. Its agent echoes each prompt back, and "wait" waits until cancelled. */
async function createSpace(page: Page, name: string, parentId?: string) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `${name} ${Date.now().toString(36)}`,
      ...(parentId && { parentId }),
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  const space = (await created.json()) as { id: string; name: string };
  // The fake host counts as another machine, whose agents are "Chat only": they can't message or report by themselves.
  expect((await page.request.put(`/api/space-levels/${space.id}`, { data: { level: "full" } })).ok()).toBe(true);
  return space;
}

const send = async (page: Page, text: string) => {
  await box(page).fill(text);
  await box(page).press("Control+Enter");
  await expect(box(page)).toHaveValue("");
};

test("what waits for a busy agent is one Queued row with its count; it opens to the entries, which you can edit or cancel", async ({
  page,
}) => {
  const space = await createSpace(page, "Queue");
  await page.goto(`/s/${space.id}`);
  await send(page, "wait");
  await expect(chat(page).getByRole("button", { name: "Stop" })).toBeVisible();
  await expect(queued(page)).toHaveCount(0);

  await send(page, "first");
  await send(page, "second");
  const head = queued(page).getByRole("button", { name: /Queued/ });
  await expect(head).toHaveText("Queued");
  await expect(queued(page).locator(".ms-count")).toHaveText("2");
  await expect(head).toHaveAttribute("aria-expanded", "false");
  await expect(queued(page).getByText("“first”")).toHaveCount(0);

  // A child's report waits there too, under the child's name.
  const child = await createSpace(page, "Child", space.id);
  await page.request.post(`/api/spaces/${child.id}/agent/prompt`, {
    data: { text: 'mcp report {"text":"tests pass"}' },
  });
  await expect(queued(page).locator(".ms-count")).toHaveText("3");

  await head.click();
  await expect(head).toHaveAttribute("aria-expanded", "true");
  const rows = queued(page).locator(".ms-queue-entries > *");
  await expect(rows).toHaveText(["You: “first”", "You: “second”", `${child.name}: “tests pass”`]);
  await expect(rows.nth(2).getByRole("link", { name: child.name })).toBeVisible();
  // Also on a phone, beside five buttons, the sender's name shows whole.
  const from = rows.nth(2).locator(".ms-queue-from");
  expect(await from.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

  // Move the second up: it goes first; the first entry can't go up.
  await expect(rows.nth(0).getByRole("button", { name: "Move up" })).toBeDisabled();
  await rows.nth(1).getByRole("button", { name: "Move up" }).click();
  await expect(rows).toHaveText(["You: “second”", "You: “first”", `${child.name}: “tests pass”`]);
  await rows.nth(0).getByRole("button", { name: "Move down" }).click();
  await expect(rows).toHaveText(["You: “first”", "You: “second”", `${child.name}: “tests pass”`]);

  // Edit the first: Esc leaves it as it was, Ctrl-Enter saves.
  await rows.nth(0).getByRole("button", { name: "Edit" }).click();
  const edit = queued(page).getByRole("textbox", { name: "Edit message" });
  await expect(edit).toBeFocused();
  await edit.fill("never mind");
  await edit.press("Escape");
  await expect(rows.nth(0)).toHaveText("You: “first”");
  await rows.nth(0).getByRole("button", { name: "Edit" }).click();
  await edit.fill("first, edited");
  await edit.press("Control+Enter");
  await expect(edit).toHaveCount(0);
  await expect(rows.nth(0)).toHaveText("You: “first, edited”");

  await rows.nth(1).getByRole("button", { name: "Cancel" }).click();
  await expect(queued(page).locator(".ms-count")).toHaveText("2");
  await expect(rows).toHaveText(["You: “first, edited”", `${child.name}: “tests pass”`]);

  // The turn ends: only the edited message is delivered, then the report, as the child's row, and the Queued row goes.
  await chat(page).getByRole("button", { name: "Stop" }).click();
  await expect(queued(page)).toHaveCount(0);
  const sent = chat(page).locator(".ms-chat-user");
  await expect(sent).toHaveText(["wait", "first, edited"]);
  await expect(chat(page).locator(".ms-inbox-row")).toHaveText(`From ${child.name}tests pass`);
  await expect(chat(page).getByText("second")).toHaveCount(0);
});
