import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Another agent's messages show whole (task 509); what's sent to one is a step like any tool call (task 512).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `${name} ${crypto.randomUUID().slice(0, 4)}`,
      ...(parentId && { parentId }),
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { id: string; name: string };
}
const stateOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
async function prompt(page: Page, id: string, text: string) {
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
  await expect.poll(() => stateOf(page, id), { timeout: 20_000 }).toBe("idle");
}
/** A turn as the fake agent plays it: each text a reply, 0 a tool call, an object a call to another agent. */
const turn = (...steps: (string | 0 | { send: string; input: object })[]) => `turn ${JSON.stringify(steps)}`;
const long = (title: string) =>
  [
    `## ${title}`,
    "I looked through the beds and wrote down what has to happen before the frost, in the order it should happen.",
    "- Lift the last potatoes and let them dry for a day.\n- Cover the leeks with straw.\n- Drain the hose and hang it in the shed.",
    "The one thing I couldn't check is whether the cold frame still closes: its hinge was rusty in the spring.",
    "End of the message.",
  ].join("\n\n");

test("incoming messages are whole, sent ones are among the collapsed steps", async ({ page }, info) => {
  test.setTimeout(90_000);
  const parent = await newSpace(page, "Garden");
  const child = await newSpace(page, "Shed", parent.id);
  const to = (text: string) => ({ send: "message_agent", input: { spaceId: child.id, text } });
  await prompt(
    page,
    parent.id,
    turn(
      0,
      0,
      to(long("Before the frost")),
      0,
      { send: "start_worker", input: { name: "Cold frame", brief: long("Fix the hinge") } },
      0,
      "I've asked the shed to get ready.",
    ),
  );
  await prompt(page, child.id, `mcp report ${JSON.stringify({ text: long("The shed is ready") })}`);
  await expect.poll(() => stateOf(page, parent.id)).toBe("idle");
  for (const text of ["The hose is drained.", "The straw is down."]) {
    // Yours in between, or they'd be one run, each message behind its row (task 547).
    await prompt(page, parent.id, turn("Noted."));
    await prompt(page, child.id, `mcp message_agent ${JSON.stringify({ spaceId: parent.id, text })}`);
    await expect.poll(() => stateOf(page, parent.id)).toBe("idle");
  }

  await page.addInitScript(() => localStorage.setItem("ms.collapseToolCalls", "1"));
  const sizes = [
    ["desktop", { width: 1440, height: 900 }, "swiss"],
    ["phone", { width: 390, height: 844 }, "swiss"],
    ["light", { width: 1440, height: 900 }, "paper"],
  ] as const;
  for (const [name, size, scheme] of sizes) {
    await page.setViewportSize(size);
    await page.goto(`/s/${parent.id}`);
    await page.evaluate((s) => localStorage.setItem("meatspace.look", JSON.stringify({ scheme: s })), scheme);
    await page.reload();
    const messages = chat(page).locator(".ms-agent-msg");
    await expect(messages).toHaveCount(3);
    await expect(messages.first()).toContainText(`From ${child.name}`);
    await expect(messages.first()).toContainText("End of the message.");
    await expect(messages.last()).toContainText("The straw is down.");
    // What it sent doesn't split its steps or show.
    const own = chat(page).locator(".ms-chat-turn").first();
    await expect(own.locator(".ms-tool-group")).toHaveCount(1);
    await expect(own.getByRole("heading", { name: "Before the frost" })).toHaveCount(0);
    // It opens at the bottom.
    const fromBottom = () =>
      chat(page)
        .locator(".ms-chat-log")
        .evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
    await expect.poll(fromBottom).toBeLessThan(2);
    await page.screenshot({ path: info.outputPath(`${name}-bottom.png`) });
    await own.locator(".ms-tool-group > .ms-row").getByRole("button").first().click();
    await expect(own.locator(".ms-tool-group")).toContainText("message_agent");
    await chat(page)
      .locator(".ms-chat-log")
      .evaluate((e) => {
        e.scrollTop = 0;
      });
    await page.screenshot({ path: info.outputPath(`${name}-top.png`) });
  }
  // Closed by hand, and it stays closed as more comes in.
  const first = chat(page).locator(".ms-agent-msg").first();
  await first.getByRole("button").first().click();
  await expect(first).not.toContainText("End of the message.");
  await prompt(page, parent.id, "quiet");
  await expect(first).not.toContainText("End of the message.");
});

test("a long chat of them loads older turns in place and stays at the bottom", async ({ page }) => {
  test.setTimeout(120_000);
  const parent = await newSpace(page, "Long");
  const child = await newSpace(page, "Sender", parent.id);
  const receive = async (title: string) => {
    await prompt(page, child.id, `mcp message_agent ${JSON.stringify({ spaceId: parent.id, text: long(title) })}`);
    await expect.poll(() => stateOf(page, parent.id)).toBe("idle");
  };
  for (let n = 0; n < 15; n++) {
    await receive(`Report ${n}`);
    await prompt(page, parent.id, turn(0, `Done ${n}.`));
  }
  await page.addInitScript(() => localStorage.setItem("ms.collapseToolCalls", "1"));
  await page.goto(`/s/${parent.id}`);
  const log = chat(page).locator(".ms-chat-log");
  const fromBottom = () => log.evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
  await expect(chat(page).locator(".ms-chat-answer").last()).toHaveText("Done 14.");
  await expect.poll(fromBottom).toBeLessThan(2);
  await receive("Newest");
  await expect(chat(page).locator(".ms-agent-msg").last()).toContainText("Newest");
  await expect.poll(fromBottom).toBeLessThan(2);
  // Up to the top of what's drawn: older runs come in and what was in view stays there.
  const count = () => chat(page).locator(".ms-agent-msg").count();
  const drawn = await count();
  const top = chat(page).locator(".ms-agent-msg").first();
  const heading = await top.locator("h2").textContent();
  await log.evaluate((e) => {
    e.scrollTop = 0;
  });
  await expect.poll(count).toBeGreaterThan(drawn);
  await expect(
    chat(page)
      .locator(".ms-agent-msg", { hasText: heading ?? "" })
      .first(),
  ).toBeInViewport();
});
