import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Task 209. The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const meter = (page: Page) => chat(page).locator(".ms-context-percent");
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });

test("the context window meter appears after a turn, shows tokens in its tooltip and survives a reload", async ({
  page,
}, info) => {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Context ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, permissionMode: "default", folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  await box(page).fill("hello");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("echo: hello");
  await expect(meter(page)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("before.png") });

  await box(page).fill("usage");
  await box(page).press("Control+Enter");
  await expect(meter(page)).toHaveText("16%");
  await page.screenshot({ path: info.outputPath("after.png") });

  await expect(meter(page)).toHaveAttribute("title", "Context window: 31k of 200k tokens used");
  await expect(chat(page).getByRole("button", { name: "About context window" })).toHaveCount(0);

  await page.reload();
  await expect(meter(page)).toHaveText("16%");
});
