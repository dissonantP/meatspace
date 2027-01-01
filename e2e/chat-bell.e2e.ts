import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The chat's bell (task 595): turns notifications on for one chat, and the App stops counting as looked at
// once its window loses focus.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const open = async (page: Page) => {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Bell ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  return id;
};
const chats = async (page: Page) =>
  ((await (await page.request.get("/api/notifications")).json()) as { chats: string[] }).chats;

test("the bell turns this chat's notifications on and off", async ({ page }, info) => {
  const id = await open(page);
  await page.getByRole("button", { name: "Notify me about this chat" }).click();
  const popover = page.getByRole("dialog", { name: "Notifications" });
  const bell = popover.getByRole("switch", { name: "Notify me when it replies" });
  await bell.click();
  await expect(bell).toBeChecked();
  await expect.poll(() => chats(page)).toContain(id);
  await expect(page.getByRole("button", { name: "Notifications on for this chat" })).toBeVisible();
  // The test browser has no push service and no permission: it says why, and push stays off here.
  await expect(popover.getByRole("switch", { name: "Push in this browser" })).not.toBeChecked();
  await page.screenshot({ path: info.outputPath("bell.png") });
  await bell.click();
  await expect.poll(() => chats(page)).not.toContain(id);
});

test("a window without focus isn't watching the chat", async ({ page }) => {
  let watches = 0;
  page.on("request", (r) => {
    if (r.url().includes("/api/notifications/watching/")) watches++;
  });
  await open(page);
  await expect.poll(() => watches).toBe(1);
  await page.evaluate(() => {
    document.hasFocus = () => false;
    window.dispatchEvent(new Event("blur"));
  });
  await page.evaluate(() => {
    document.hasFocus = () => true;
    window.dispatchEvent(new Event("focus"));
  });
  await expect.poll(() => watches).toBe(2);
});
