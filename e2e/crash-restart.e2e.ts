import { rmSync, writeFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";
import { crashHost, FAKE_FOLDER, hostUp, restartHost } from "../playwright.config";
import { pinRow, unpinAll } from "./pins";

// The crash host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake hosts of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });

test.afterEach(({ page }) => unpinAll(page));

test("a crashed agent: the chat ends with its exit code and time and Restart, the composer is off and the space shows crashed; Restart restarts it with its history", async ({
  page,
}, info) => {
  const name = `Crashy ${Date.now().toString(36)}`;
  const created = await page.request.post("/api/spaces", {
    data: { name, settings: { host: crashHost(info.project.name), folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  await box(page).fill("hi");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent")).toHaveText("echo: hi");

  await box(page).fill("crash");
  await box(page).press("Control+Enter");
  const card = chat(page).getByRole("alert").filter({ hasText: "exited" });
  await expect(card).toHaveText(/^Claude Code exited\s· code\s1\s· \d{1,2}:\d{2}.*Restart$/);
  await expect(box(page)).toBeDisabled();
  await expect(chat(page).getByRole("button", { name: "Attach files" })).toBeDisabled();
  await page.getByRole("button", { name: "Pin Chat tab" }).click();
  const view = page.getByRole("region", { name, exact: true });
  await expect(view.getByRole("heading", { name }).getByRole("img", { name: "crashed" })).toBeVisible();
  if (info.project.name !== "phone")
    await expect(pinRow(page).getByRole("img", { name: "crashed" }).first()).toBeVisible();
  await page.screenshot({ path: info.outputPath("crashed.png") });

  // It stays crashed across a reload, until it's restarted.
  await page.reload();
  await expect(card).toBeVisible();
  await expect(box(page)).toBeDisabled();

  // The restart is held until the restarting state is seen: a quick one would be over before it's checked.
  let release!: () => void;
  const held = new Promise<void>((r) => {
    release = r;
  });
  await page.route("**/agent/restart", async (route) => {
    await held;
    await route.continue();
  });
  await card.getByRole("button", { name: "Restart" }).click();
  await expect(chat(page).getByRole("status").filter({ hasText: "Restarting Claude Code…" })).toBeVisible();
  await expect(card).toBeHidden();
  release();
  await expect(chat(page).getByRole("status").filter({ hasText: "Restarting" })).toBeHidden({ timeout: 15_000 });
  await expect(box(page)).toBeEnabled();
  await expect(view.getByRole("heading", { name }).getByRole("img", { name: "idle" })).toBeVisible();
  await expect(chat(page).locator(".ms-chat-agent").first()).toHaveText("echo: hi");

  await box(page).fill("again");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("echo: again");
});

// QA (task 108). In this file, not a file of its own: the tests here share each project's crash host,
// whose one adapter process a crash takes down, so they run one after another.
const card = (page: Page) => chat(page).getByRole("alert").filter({ hasText: "exited" });
const restarting = (page: Page) => chat(page).getByRole("status").filter({ hasText: "Restarting" });
const replies = (page: Page) => chat(page).locator(".ms-chat-agent");

async function openSpace(page: Page, host: string) {
  const name = `CrashQA ${Date.now().toString(36)}`;
  const created = await page.request.post("/api/spaces", {
    data: { name, settings: { host, permissionMode: "default", folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}`);
  return { id, name };
}

async function say(page: Page, text: string, reply: string | RegExp) {
  await box(page).fill(text);
  await box(page).press("Control+Enter");
  // A fresh adapter can take a while to start on a busy machine.
  await expect(replies(page).last()).toHaveText(reply, { timeout: 15_000 });
}

test("an adapter killed from outside: the card has the signal and time, the navigator shows crashed; Restart brings back the chat, mode and model", async ({
  page,
}, info) => {
  const { name } = await openSpace(page, crashHost(info.project.name));
  await say(page, "hello", "echo: hello");
  // The adapter's process group, from the adapter itself: the fifth field of its stat, after its name.
  await say(page, "cat /proc/self/stat", /\) \w /);
  const group = Number((await replies(page).last().textContent())?.split(") ")[1]?.split(" ")[2]);
  expect(group).toBeGreaterThan(1);
  await chat(page).getByRole("button", { name: "Model: default" }).click();
  await page.getByRole("menu", { name: "Model" }).getByRole("menuitemradio", { name: "haiku" }).click();
  await chat(page).getByRole("button", { name: "Permission mode: default" }).click();
  await page.getByRole("menu", { name: "Permission mode" }).getByRole("menuitemradio", { name: "plan" }).click();
  await expect(chat(page).getByRole("button", { name: "Permission mode: plan" })).toBeVisible();
  // The chip changes before the agent has it; kill only once it does, so no switch is cut off.
  await say(page, "role", /"mode":"plan"/);

  process.kill(-group, "SIGKILL");

  await expect(card(page)).toHaveText(/^Claude Code exited\s· (signal\sSIGKILL|code\s\d+)\s· \d{1,2}:\d{2}.*Restart$/);
  await expect(box(page)).toBeDisabled();
  await expect(chat(page).getByRole("button", { name: "Send" })).toBeDisabled();
  // The chips are gone or off.
  await expect(chat(page).locator(".ms-composer-bar button:enabled")).toHaveCount(0);
  await page.getByRole("button", { name: "Pin Chat tab" }).click();
  const view = page.getByRole("region", { name, exact: true });
  await expect(view.getByRole("heading", { name }).getByRole("img", { name: "crashed" })).toBeVisible();
  if (info.project.name !== "phone") {
    await expect(pinRow(page).getByRole("img", { name: "crashed" }).first()).toBeVisible();
  }
  await page.screenshot({ path: info.outputPath("killed.png") });

  await card(page).getByRole("button", { name: "Restart" }).click();
  await expect(restarting(page)).toBeHidden({ timeout: 15_000 });
  await expect(box(page)).toBeEnabled();
  await expect(replies(page).first()).toHaveText("echo: hello");
  await expect(chat(page).getByRole("button", { name: "Model: haiku" })).toBeVisible();
  await expect(chat(page).getByRole("button", { name: "Permission mode: plan" })).toBeVisible();
  await say(page, "role", /"model":"haiku"/);
  await expect(replies(page).last()).toContainText('"mode":"plan"');
  await page.screenshot({ path: info.outputPath("restarted.png") });
});

test("a Restart that fails says why and leaves Restart to try again, which works once the host is back", async ({
  page,
}, info) => {
  const host = restartHost(info.project.name);
  writeFileSync(hostUp(host), "");
  try {
    await openSpace(page, host);
    await say(page, "hello", "echo: hello");
    // The host goes down with the agent.
    rmSync(hostUp(host));
    await box(page).fill("crash");
    await box(page).press("Control+Enter");
    await expect(card(page)).toBeVisible();
    await card(page).getByRole("button", { name: "Restart" }).click();
    await expect(card(page)).toBeVisible({ timeout: 15_000 });
    await expect(chat(page).getByRole("alert").filter({ hasNotText: "exited" })).toBeVisible();
    await expect(chat(page).getByRole("alert").filter({ hasNotText: "exited" })).toContainText(
      "couldn't start the agent",
    );
    await expect(box(page)).toBeDisabled();
    await page.screenshot({ path: info.outputPath("restart-failed.png") });

    writeFileSync(hostUp(host), "");
    await card(page).getByRole("button", { name: "Restart" }).click();
    await expect(restarting(page)).toBeHidden({ timeout: 15_000 });
    await expect(card(page)).toBeHidden();
    await expect(box(page)).toBeEnabled({ timeout: 15_000 });
    await expect(replies(page).first()).toHaveText("echo: hello");
    await say(page, "back", "echo: back");
  } finally {
    rmSync(hostUp(host), { force: true });
  }
});

test("Restart twice in a row starts one agent, and the chat works after", async ({ page }, info) => {
  await openSpace(page, crashHost(info.project.name));
  await say(page, "hello", "echo: hello");
  await box(page).fill("crash");
  await box(page).press("Control+Enter");
  const restart = card(page).getByRole("button", { name: "Restart" });
  await restart.dblclick();
  await expect(restarting(page)).toBeHidden({ timeout: 15_000 });
  await expect(card(page)).toBeHidden();
  await expect(chat(page).getByRole("alert")).toHaveCount(0);
  await expect(box(page)).toBeEnabled();
  // Its session is open once in the adapter.
  await say(page, "open", /^\[/);
  const open = JSON.parse((await replies(page).last().textContent()) ?? "[]") as string[];
  expect(new Set(open).size).toBe(open.length);
  await say(page, "again", "echo: again");
});

test("a drop on a crashed chat doesn't attach, and the chips are off", async ({ page }, info) => {
  await openSpace(page, crashHost(info.project.name));
  await say(page, "hello", "echo: hello");
  await box(page).fill("crash");
  await box(page).press("Control+Enter");
  await expect(card(page)).toBeVisible();
  await chat(page)
    .locator(".ms-chat-log")
    .evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(["x"], "x.txt", { type: "text/plain" }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    });
  await expect(chat(page).locator(".ms-composer").getByRole("list", { name: "Attached" })).toHaveCount(0);
  await expect(chat(page).locator(".ms-composer-bar button:enabled")).toHaveCount(0);
});

test("two spaces whose agents crash together: each restarts on its own, with its own chat", async ({ page }, info) => {
  const host = crashHost(info.project.name);
  const first = await openSpace(page, host);
  await say(page, "first", "echo: first");
  const second = await openSpace(page, host);
  await say(page, "second", "echo: second");
  // One adapter process runs both: a crash takes both down.
  await box(page).fill("crash");
  await box(page).press("Control+Enter");
  await expect(card(page)).toBeVisible();

  await page.goto(`/s/${first.id}`);
  await expect(card(page)).toBeVisible();
  await expect(box(page)).toBeDisabled();
  await card(page).getByRole("button", { name: "Restart" }).click();
  await expect(box(page)).toBeEnabled({ timeout: 15_000 });
  await say(page, "first again", "echo: first again");

  await page.goto(`/s/${second.id}`);
  await expect(card(page)).toBeVisible();
  await card(page).getByRole("button", { name: "Restart" }).click();
  await expect(box(page)).toBeEnabled({ timeout: 15_000 });
  await expect(replies(page).first()).toHaveText("echo: second");
  await say(page, "second again", "echo: second again");
});
