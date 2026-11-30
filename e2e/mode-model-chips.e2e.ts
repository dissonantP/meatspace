import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const lastReply = (page: Page) => chat(page).locator(".ms-chat-agent").last();

/** A new space on the fake host, open on its Chat tab, in Ask mode (`default`) on the default model. */
async function openSpace(page: Page) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Chips ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, permissionMode: "default", folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
}

test("no chips before the agent starts; then its mode and model, and picking one switches the running agent", async ({
  page,
}, info) => {
  await openSpace(page);
  await expect(chat(page).getByRole("button", { name: /^Model/ })).toHaveCount(0);
  await box(page).fill("hello");
  await box(page).press("Control+Enter");
  const mode = chat(page).getByRole("button", { name: "Permission mode: default" });
  const model = chat(page).getByRole("button", { name: "Model: default" });
  await expect(mode).toBeVisible();
  await expect(model).toBeVisible();

  // The model: the chip shows it, and the next reply is on it.
  await model.click();
  const models = page.getByRole("menu", { name: "Model" });
  await expect(models.getByRole("menuitemradio", { checked: true })).toHaveText("default");
  await expect(models.getByRole("menuitemradio", { checked: true })).toBeFocused();
  await page.screenshot({ path: info.outputPath("model-menu.png") });
  await models.getByRole("menuitemradio", { name: "opus" }).click();
  await expect(chat(page).getByRole("button", { name: "Model: opus" })).toBeVisible();
  await box(page).fill("role");
  await box(page).press("Control+Enter");
  await expect(lastReply(page)).toContainText('"model":"opus"');

  // Plan mode: the agent plans the edit instead of making it.
  await mode.click();
  await page.getByRole("menu", { name: "Permission mode" }).getByRole("menuitemradio", { name: "plan" }).click();
  await expect(chat(page).getByRole("button", { name: "Permission mode: plan" })).toBeVisible();
  await box(page).fill("edit notes.md");
  await box(page).press("Control+Enter");
  await expect(lastReply(page)).toHaveText("Plan: edit notes.md");

  // A reload keeps both.
  await page.reload();
  await expect(chat(page).getByRole("button", { name: "Permission mode: plan" })).toBeVisible();
  await expect(chat(page).getByRole("button", { name: "Model: opus" })).toBeVisible();
  await page.screenshot({ path: info.outputPath("chips.png") });
});

test("a mode the agent refuses shows why, and the chip keeps the mode it's in", async ({ page }) => {
  await openSpace(page);
  await box(page).fill("hello");
  await box(page).press("Control+Enter");
  await chat(page).getByRole("button", { name: "Permission mode: default" }).click();
  await page.getByRole("menu", { name: "Permission mode" }).getByRole("menuitemradio", { name: "broken" }).click();
  await expect(chat(page).getByRole("alert")).toContainText("broken mode");
  await expect(chat(page).getByRole("button", { name: "Permission mode: default" })).toBeVisible();
});
