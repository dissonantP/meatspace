import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The messages others send between two of yours are one block: a row each, over one update (task 547).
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
  // The fake host counts as another machine, whose agents are "Chat only": they can't message or report by themselves.
  expect((await page.request.put(`/api/space-levels/${space.id}`, { data: { level: "full" } })).ok()).toBe(true);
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

/** The agent answers this message with `reply`: the fake one goes by its last line. */
const answers = (reply: string) => `turn ${JSON.stringify([reply])}`;
const ASK =
  "Run this on the server:\n\n```\nsudo systemctl restart harvest\n```\n\nTell me once it's done.\n\n<needs-you/>";

test("a run of messages is one block with one update, until you write", async ({ page }, info) => {
  test.setTimeout(120_000);
  const parent = await newSpace(page, "Orchard");
  const child = await newSpace(page, "Barn", parent.id);
  await prompt(page, parent.id, "reply with Ready.");
  const tell = async (text: string) => {
    await send(page, child.id, parent.id, text);
    await expect.poll(() => stateOf(page, parent.id)).toBe("idle");
  };
  await tell(answers("The ladder is being fixed."));
  await tell(answers("The ladder is fixed. The gate is being tested."));
  await tell(answers(`The ladder is fixed and the gate passed.\n\n${ASK}`));
  // Nothing new: the update and what it asks stay.
  await tell(answers("<nothing-new/>"));

  await page.goto(`/s/${parent.id}`);
  const rows = chat(page).locator(".ms-agent-turn");
  const update = chat(page).getByText("The ladder is fixed and the gate passed.", { exact: true });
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
  const oneUpdate = async () => {
    await expect(rows).toHaveCount(4);
    await expect(update).toBeVisible();
    await expect(chat(page).locator(".ms-chat-agent")).toHaveCount(2); // "Ready." and the update.
  };
  await oneUpdate();
  await shots("closed", oneUpdate);
  const open = async () => {
    await rows.first().getByRole("button").first().click();
    await expect(rows.first().locator(".ms-run-msg")).toContainText("turn");
    await expect(rows.first().locator(".ms-agent-msg")).toHaveCount(0);
    await expect(rows.first()).not.toContainText("nothing-new");
  };
  await shots("opened", open);

  // You write: the update stays, and the next one starts fresh.
  await prompt(page, parent.id, "reply with Restarted it.");
  await tell(answers("The pond is being drained."));
  await page.reload();
  await expect(update).toBeVisible();
  await expect(rows).toHaveCount(4);
  await expect(chat(page).locator(".ms-agent-msg")).toHaveCount(1); // The lone one after your reply.
  await shots("replied", () => expect(update).toBeAttached());

  // A turn still running leaves the update standing.
  await send(page, child.id, parent.id, "wait");
  await page.reload();
  await expect(rows).toHaveCount(6);
  await expect(chat(page).locator(".ms-chat-working")).toBeVisible();
  await expect(chat(page).getByText("The pond is being drained.", { exact: true })).toBeVisible();
  await shots("running", () => expect(chat(page).locator(".ms-chat-working")).toBeVisible());
  await chat(page).getByRole("button", { name: /Stop/ }).click();
  await expect.poll(() => stateOf(page, parent.id)).toBe("idle");
  await expect(chat(page).getByText("The pond is being drained.", { exact: true })).toBeVisible();
});
