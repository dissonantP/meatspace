import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The "Collapse agent-to-agent calls" switch makes another agent's turn one row, with what's for you after it (task 528).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

// Its spaces go with it, so their agents don't run on into the tests after.
const made: string[] = [];
test.afterEach(async ({ page }) => {
  for (const id of made.splice(0).reverse()) await page.request.delete(`/api/spaces/${id}`);
});

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `${name} ${crypto.randomUUID().slice(0, 4)}`,
      ...(parentId && { parentId }),
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  const space = (await res.json()) as { id: string; name: string };
  made.push(space.id);
  return space;
}
const stateOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
async function prompt(page: Page, id: string, text: string, until = "idle") {
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
  await expect.poll(() => stateOf(page, id), { timeout: 20_000 }).toBe(until);
}
const send = (page: Page, from: string, to: string, text: string) =>
  prompt(page, from, `mcp message_agent ${JSON.stringify({ spaceId: to, text })}`);

test("another agent's turns are one row each, and what's for you stays out", async ({ page }, info) => {
  test.setTimeout(90_000);
  const parent = await newSpace(page, "Orchard");
  const child = await newSpace(page, "Barn", parent.id);
  const gate = await newSpace(page, "Gate", parent.id);
  await prompt(page, parent.id, "reply with Ready.");
  // The first turn ends on a reply flagged `<nothing-new/>`, after a remark: the reply shows all the same.
  await send(page, child.id, parent.id, "aside");
  await expect.poll(() => stateOf(page, parent.id)).toBe("idle");
  // Yours in between, or they'd be one run, each message behind its row (task 547).
  await prompt(page, parent.id, "reply with Ready.");
  await send(page, gate.id, parent.id, "The latch is fixed.");
  await expect.poll(() => stateOf(page, parent.id)).toBe("idle");
  await prompt(page, parent.id, "reply with Ready.");
  await send(page, child.id, parent.id, "The ladder is back.");
  await expect.poll(() => stateOf(page, parent.id)).toBe("idle");

  await page.goto(`/s/${parent.id}`);
  const rows = chat(page).locator(".ms-agent-turn");
  const messages = chat(page).locator(".ms-agent-msg");
  await expect(messages).toHaveCount(3);
  await expect(rows).toHaveCount(0);
  const reply = chat(page).getByText("Same report.", { exact: true });
  await expect(reply).toBeVisible();
  // Loaded at each size, as a phone shows the chat then, not the navigator.
  const shots = async (name: string, ready: () => Promise<unknown>) => {
    for (const [size, viewport] of [
      ["desktop", { width: 1440, height: 900 }],
      ["phone", { width: 390, height: 844 }],
    ] as const) {
      await page.setViewportSize(viewport);
      await page.reload();
      await ready();
      await page.screenshot({ path: info.outputPath(`${name}-${size}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
  };
  await shots("off", () => expect(messages).toHaveCount(3));

  await page.getByRole("button", { name: "Chat options" }).click();
  await page.getByRole("switch", { name: "Collapse agent-to-agent calls" }).check();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(3);
  await expect(messages).toHaveCount(0);
  await expect(rows.nth(1)).toContainText(`Received message from ${gate.name}`);
  await expect(rows.last()).toContainText(`Received message from ${child.name}`);
  await expect(chat(page)).toContainText("The latch is fixed.");
  await expect(reply).toBeVisible();
  await shots("on", () => expect(rows).toHaveCount(3));
  await expect(rows).toHaveCount(3);
  const open = async () => {
    await rows.first().getByRole("button").first().click();
    // The message itself, with no second row to open.
    await expect(rows.first()).toContainText("aside");
    await expect(rows.first().locator(".ms-agent-msg")).toHaveCount(0);
  };
  await shots("on-open", open);
  await open();
});

for (const collapse of [false, true])
  test(`a scheduled run's reply shows, with "nothing new" flagged and collapsing ${collapse ? "on" : "off"}`, async ({
    page,
  }, info) => {
    const space = await newSpace(page, "Well");
    await prompt(page, space.id, "reply with Ready.");
    const res = await page.request.post("/api/tasks", {
      data: {
        name: "Check the well",
        spaceId: space.id,
        schedule: "0 3 * * *",
        action: { kind: "prompt", text: "aside" },
      },
    });
    expect(res.ok()).toBe(true);
    const task = (await res.json()) as { id: string };
    expect((await page.request.post(`/api/tasks/${task.id}/run`)).ok()).toBe(true);
    await page.addInitScript(
      (on) => {
        localStorage.setItem("ms.collapseToolCalls", on);
        localStorage.setItem("ms.collapseAgentCalls", on);
      },
      collapse ? "1" : "",
    );
    await page.goto(`/s/${space.id}`);
    await expect(chat(page).locator(".ms-chat-answer").last()).toHaveText("Same report.", { timeout: 20_000 });
    await expect(chat(page)).not.toContainText("nothing-new");
    await page.screenshot({ path: info.outputPath("schedule.png") });
    await page.request.delete(`/api/tasks/${task.id}`);
  });

test("a running turn shows the agent working, and its question and your message stay out", async ({ page }, info) => {
  test.setTimeout(90_000);
  const parent = await newSpace(page, "Pond");
  const child = await newSpace(page, "Reeds", parent.id);
  await prompt(page, parent.id, "reply with Ready.");
  await page.addInitScript(() => localStorage.setItem("ms.collapseAgentCalls", "1"));
  await page.goto(`/s/${parent.id}`);
  await send(page, child.id, parent.id, "wait");
  const rows = chat(page).locator(".ms-agent-turn");
  await expect(rows).toHaveCount(1);
  await expect(chat(page).locator(".ms-chat-working")).toBeVisible();
  await page.screenshot({ path: info.outputPath("working.png") });
  await page.getByRole("textbox", { name: /Message/ }).fill("Leave the lilies.");
  await page.keyboard.press("Control+Enter");
  // It waits for the agent; "Send now" puts it into the running turn.
  await chat(page)
    .getByRole("button", { name: /Queued/ })
    .click();
  await chat(page).getByRole("button", { name: "Send now" }).click();
  await expect(chat(page).locator(".ms-chat-said").last()).toHaveText("Leave the lilies.");
  await expect.poll(() => stateOf(page, parent.id)).toBe("idle");
  await expect(rows.locator(".ms-chat-said")).toHaveCount(0);

  await send(page, child.id, parent.id, "tool");
  await expect(chat(page).locator(".ms-perm")).toBeVisible();
  await expect(rows).toHaveCount(2);
  await expect(rows.locator(".ms-perm")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("permission.png") });
  // Answered, so it doesn't stay blocked for the tests after this one.
  await chat(page).locator(".ms-perm").getByRole("button").first().click();
  await expect.poll(() => stateOf(page, parent.id)).toBe("idle");
});
