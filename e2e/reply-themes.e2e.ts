import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Ready-made parts in a reply, the theme switch in the bottom bar and the reply format setting (task 516).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");
// The settings are the server's, so these go one at a time.
test.describe.configure({ mode: "serial" });

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => page.getByRole("textbox", { name: "Message" });

const BOARD = [
  "root = Board([a, b, c, d, e])",
  'a = Figure("4 of 6 done.", "Nothing needs you until **the last step**.", "good")',
  'b = Steps([["Copy the database", "41 minutes", "done"], ["Copy the photos", "9,214 photos", "done"], ["Run both side by side", "18 of 48 hours", "now"], ["Switch the address", "needs your yes", "next"]], "The move")',
  'c = Note("2 photos didn\'t copy. I\'m trying them again.", "warn")',
  'd = Table(["Search", "Found", "A month"], [["Built-in", "62%", "$0"], ["Finch", "88%", "$19"], ["Quarry", "92%", "$140"]], "Search", "Finch")',
  'e = Choice("Where should the photos go?", [["Cloud storage", "$6 a month", "backups included"], ["Our server", "free", "we run backups"]], "Cloud storage")',
].join("\n");
const CHART = [
  "root = Board([a])",
  'a = Chart("bar", ["Built-in", "Finch", "Quarry"], [40, 120, 480], "Speed", "ms", "Finch")',
].join("\n");
const fence = (source: string) => `\`\`\`openui\n${source}\n\`\`\``;
const REPLY = `Here's where it stands.\n\n${fence(BOARD)}`;

async function replied(page: Page, ...replies: string[]) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `Parts ${crypto.randomUUID().slice(0, 8)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  const { id } = (await res.json()) as { id: string };
  for (const [i, reply] of replies.entries()) {
    // The fake agent says what a file holds, so your own message doesn't carry the block.
    const file = join(FAKE_FOLDER, `reply-${id}-${i}.md`);
    writeFileSync(file, reply);
    const sent = await page.request.post(`/api/spaces/${id}/agent/prompt`, {
      data: { text: `cat ${file}` },
    });
    expect(sent.ok()).toBe(true);
    await expect
      .poll(async () => ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state)
      .toBe("idle");
  }
  await page.goto(`/s/${id}`);
  return id;
}
const settings = async (page: Page) => (await (await page.request.get("/api/settings/replies")).json()) as object;
async function setTheme(page: Page, name: string) {
  await page.getByRole("button", { name: /^Reply style/ }).click();
  await page.getByRole("menuitemradio", { name, exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).toHaveAttribute("data-reply-theme", name.toLowerCase());
}

test.afterAll(async ({ browser }) => {
  const page = await browser.newPage();
  await page.request.put("/api/settings/replies", { data: { format: "html", theme: "now" } });
  await page.request.put("/api/settings/replies/prompt", { data: { prompt: "" } });
  await page.close();
});

test("parts are drawn, and picking an option fills the box without sending", async ({ page }) => {
  await replied(page, REPLY);
  const board = chat(page).locator(".ms-parts");
  await expect(board.getByText("4 of 6 done.")).toBeVisible();
  await expect(chat(page).locator("pre")).toHaveCount(0);
  const cloud = board.getByRole("button", { name: /Cloud storage/ });
  await cloud.click();
  await expect(box(page)).toHaveValue("Cloud storage");
  await expect(cloud).toHaveAttribute("aria-pressed", "true");
  await board.getByRole("button", { name: /Our server/ }).click();
  await expect(box(page)).toHaveValue("Our server");
  await expect(chat(page).locator(".ms-chat-said")).toHaveCount(1);
  const found = board.getByRole("button", { name: "Found" });
  await found.click();
  await found.click();
  await expect(board.locator(".ms-part-table tbody tr").first()).toContainText("Quarry");
});

test("a step to do, its command and a card of parts are drawn, and the command copies as written", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const source = [
    "root = Board([todo, card])",
    'todo = Do([["Mount the disk", "sudo mount /dev/sdb1 /mnt/backup"]])',
    'card = Card([n, Code("df -h")], "Afterwards", "warn")',
    'n = Note("Nothing is written until then.")',
  ].join("\n");
  await replied(page, fence(source));
  const board = chat(page).locator(".ms-parts");
  await expect(board.getByRole("heading", { name: "Do this now" })).toBeVisible();
  await expect(board.locator(".ms-part-held").getByText("Nothing is written until then.")).toBeVisible();
  await board.locator(".ms-tile-do").getByRole("button", { name: "Copy" }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe("sudo mount /dev/sdb1 /mnt/backup");
});

test("a block that can't be read stays readable", async ({ page }) => {
  await replied(page, fence('root = Board([a])\na = Image("https://example.com/a.png")'));
  await expect(chat(page).locator("pre")).toContainText("root = Board");
  await expect(chat(page).locator(".ms-parts")).toHaveCount(0);
});

test("the bottom bar's theme restyles older replies and is kept", async ({ page }) => {
  await replied(page, REPLY, `Speed, too.\n\n${fence(CHART)}`, "**Yes.** A plain reply with a `code` word.");
  await expect(chat(page).locator(".ms-parts")).toHaveCount(2);
  const width = page.viewportSize()?.width ?? 1440;
  await page.setViewportSize({ width, height: 1500 });
  await setTheme(page, "Zine");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-reply-theme", "zine");
  expect(await settings(page)).toMatchObject({ theme: "zine" });
  await setTheme(page, "Now");
});

test("the bottom bar's menu sets the format and the theme in one go", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: /^Reply style/ }).click();
  const menu = page.getByRole("menu", { name: "Reply style" });
  await menu.getByRole("group", { name: "Format" }).getByRole("menuitemradio", { name: "OpenUI" }).click();
  await menu.getByRole("group", { name: "Theme" }).getByRole("menuitemradio", { name: "Board" }).click();
  await expect(menu.getByRole("menuitemradio", { name: "OpenUI" })).toBeChecked();
  await expect(menu.getByRole("menuitemradio", { name: "Board" })).toBeChecked();
  await expect.poll(() => settings(page)).toMatchObject({ format: "openui", theme: "board" });
  await page.request.put("/api/settings/replies", { data: { format: "html", theme: "now" } });
});

test("Admin sets the reply format", async ({ page }) => {
  await page.goto("/admin/agent-clis");
  const panel = page.getByRole("region", { name: "Chat replies" });
  await panel.getByText("OpenUI").click();
  await expect.poll(() => settings(page)).toMatchObject({ format: "openui" });
  await page.reload();
  await expect(panel.getByRole("radio", { name: "OpenUI" })).toBeChecked();
});

test("No theme takes the tiles away, and a prompt is written from the menu and kept", async ({ page }) => {
  await replied(page, REPLY);
  const menu = page.getByRole("button", { name: /^Reply style/ });
  await menu.click();
  await page.getByRole("menuitemradio", { name: "No theme" }).click();
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).toHaveAttribute("data-reply-theme", "none");
  await expect(chat(page).locator(".ms-parts .ms-tile").first()).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await menu.click();
  await page.getByRole("menuitem", { name: "Add a prompt…" }).click();
  const dialog = page.getByRole("dialog", { name: "Reply prompt" });
  await dialog.getByRole("textbox").fill("Lead with the answer.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => settings(page)).toMatchObject({ prompt: "Lead with the answer.", theme: "none" });
  await menu.click();
  await expect(page.getByRole("menuitem", { name: "Edit prompt…" })).toBeVisible();
});

test("the prompt can be typed with a phone's keyboard up", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "the phone's keyboard");
  await replied(page, REPLY);
  await page.getByRole("button", { name: /^Reply style/ }).click();
  await page.getByRole("menuitem", { name: /^(Add a|Edit) prompt…$/ }).click();
  const text = page.getByRole("dialog", { name: "Reply prompt" }).getByRole("textbox");
  await text.focus();
  // The keyboard, as Android Chrome opens it: the window shrinks.
  await page.setViewportSize({ width: 375, height: 300 });
  await expect(page.locator("html")).toHaveAttribute("data-keyboard");
  await expect(text).toBeVisible();
  await text.pressSequentially("Short.");
  await expect(text).toHaveValue(/Short\./);
});
