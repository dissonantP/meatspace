import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for task 113. The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const replies = (page: Page) => chat(page).locator(".ms-chat-agent");
const modeChip = (page: Page, mode: string) => chat(page).getByRole("button", { name: `Permission mode: ${mode}` });
const modelChip = (page: Page, model: string) => chat(page).getByRole("button", { name: `Model: ${model}` });

async function openSpace(page: Page) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `ChipsQA ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, permissionMode: "default", folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
}

async function say(page: Page, text: string, reply: string | RegExp) {
  await box(page).fill(text);
  await box(page).press("Control+Enter");
  await expect(replies(page).last()).toHaveText(reply);
}

test("the chips while the agent works: the model switches mid-turn, and the next turn is on it", async ({
  page,
}, info) => {
  await openSpace(page);
  await say(page, "hello", "echo: hello");
  await box(page).fill("wait");
  await box(page).press("Control+Enter");
  await expect(chat(page).getByRole("button", { name: "Stop" })).toBeVisible();
  await modelChip(page, "default").click();
  const menu = page.getByRole("menu", { name: "Model" });
  await page.screenshot({ path: info.outputPath("menu-working.png") });
  // The menu fits the window.
  const rect = await menu.boundingBox();
  const vp = page.viewportSize();
  expect(rect && vp && rect.x >= 0 && rect.y >= 0 && rect.x + rect.width <= vp.width).toBe(true);
  await menu.getByRole("menuitemradio", { name: "sonnet" }).click();
  await expect(modelChip(page, "sonnet")).toBeVisible();
  await chat(page).getByRole("button", { name: "Stop" }).click();
  await expect(chat(page).getByRole("button", { name: "Stop" })).toBeHidden();
  await say(page, "role", /"model":"sonnet"/);
});

test("the chips follow the agent: a model or mode it switches to itself shows", async ({ page }) => {
  await openSpace(page);
  await say(page, "hello", "echo: hello");
  await say(page, "use sonnet", /.*/);
  await expect(modelChip(page, "sonnet")).toBeVisible();
  await modeChip(page, "default").click();
  await page.getByRole("menu", { name: "Permission mode" }).getByRole("menuitemradio", { name: "plan" }).click();
  await expect(modeChip(page, "plan")).toBeVisible();
  await say(page, "leave plan", /.*/);
  await expect(modeChip(page, "default")).toBeVisible();
  await page.reload();
  await expect(modeChip(page, "default")).toBeVisible();
  await expect(modelChip(page, "sonnet")).toBeVisible();
});

test("by keyboard: Enter opens a chip's menu, the arrows move, Enter picks, and Esc closes it back to the chip", async ({
  page,
}) => {
  await openSpace(page);
  await say(page, "hello", "echo: hello");
  await modelChip(page, "default").focus();
  await page.keyboard.press("Enter");
  const menu = page.getByRole("menu", { name: "Model" });
  await expect(menu.getByRole("menuitemradio", { name: "default" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu).toBeHidden();
  await expect(modelChip(page, "default")).toBeFocused();

  await page.keyboard.press("Enter");
  await expect(menu.getByRole("menuitemradio", { name: "default" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu.getByRole("menuitemradio", { name: "opus" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(modelChip(page, "opus")).toBeVisible();
  await say(page, "role", /"model":"opus"/);
});

test("plan mode from the chip: an edit is planned, not made, until the mode is back", async ({ page }) => {
  await openSpace(page);
  await say(page, "hello", "echo: hello");
  await modeChip(page, "default").click();
  await page.getByRole("menu", { name: "Permission mode" }).getByRole("menuitemradio", { name: "plan" }).click();
  await say(page, "edit a.md", "Plan: edit a.md");
  await modeChip(page, "plan").click();
  await page.getByRole("menu", { name: "Permission mode" }).getByRole("menuitemradio", { name: "acceptEdits" }).click();
  await expect(modeChip(page, "acceptEdits")).toBeVisible();
  await say(page, "role", /"mode":"acceptEdits"/);
});
