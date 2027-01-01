import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for task 101. The fake host is one playwright.config.ts gives the server it starts: its agent
// echoes each prompt back, and "wait" waits until cancelled.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message", exact: true });
const queued = (page: Page) => chat(page).locator(".ms-queue");
const head = (page: Page) => queued(page).getByRole("button", { name: /Queued/ });
const count = (page: Page) => queued(page).locator(".ms-count");
const rows = (page: Page) => queued(page).locator(".ms-queue-entries > *");
const edit = (page: Page) => queued(page).getByRole("textbox", { name: "Edit message" });
const agentState = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}/agent`)).json()) as { state: string } | null)?.state ?? null;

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

const prompt = (page: Page, id: string, text: string) =>
  page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } });

/** A space whose agent is held in a "wait" turn, so what's sent meanwhile waits in its queue. */
async function busySpace(page: Page, name = "Queue QA") {
  const space = await createSpace(page, name);
  expect((await prompt(page, space.id, "wait")).ok()).toBe(true);
  await expect.poll(() => agentState(page, space.id)).toBe("running");
  return space;
}

/** Queues `text` through the API; returns the entry's id. */
async function queue(page: Page, id: string, text: string) {
  const res = await prompt(page, id, text);
  expect(res.status()).toBe(202);
  return ((await res.json()) as { id: string }).id;
}

test("keyboard only: open the Queued row, edit an entry (Shift-Enter for a new line), cancel another, close it", async ({
  page,
}, info) => {
  const space = await busySpace(page);
  await page.goto(`/s/${space.id}`);
  await box(page).fill("one");
  await box(page).press("Control+Enter");
  await box(page).fill("two");
  await box(page).press("Control+Enter");
  await expect(count(page)).toHaveText("2");

  // Tab backwards from the message box reaches the Queued row; Enter opens it, Space closes and reopens it.
  await box(page).focus();
  for (let i = 0; i < 10 && !(await head(page).evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press("Shift+Tab");
  await expect(head(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(head(page)).toHaveAttribute("aria-expanded", "true");
  await page.keyboard.press("Space");
  await expect(head(page)).toHaveAttribute("aria-expanded", "false");
  await page.keyboard.press("Space");
  await expect(rows(page)).toHaveText(["You: “one”", "You: “two”"]);

  // Tab to the first entry's Edit and open it with Enter; Shift-Enter adds a line, Ctrl-Enter saves.
  const editOne = rows(page).nth(0).getByRole("button", { name: "Edit" });
  for (let i = 0; i < 10 && !(await editOne.evaluate((el) => el === document.activeElement)); i++)
    await page.keyboard.press("Tab");
  await expect(editOne).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(edit(page)).toBeFocused();
  await expect(edit(page)).toHaveValue("one");
  await page.keyboard.type(" more");
  await page.keyboard.press("Shift+Enter");
  await page.keyboard.type("second line");
  await expect(edit(page)).toHaveValue("one more\nsecond line");
  await page.screenshot({ path: info.outputPath("keyboard-editing.png") });
  await page.keyboard.press("Control+Enter");
  await expect(edit(page)).toHaveCount(0);
  await expect(rows(page).nth(0)).toContainText("one more");

  // Cancel the second with the keyboard.
  const cancelTwo = rows(page).nth(1).getByRole("button", { name: "Cancel" });
  await cancelTwo.focus();
  await page.keyboard.press("Enter");
  await expect(count(page)).toHaveText("1");
  await expect(rows(page)).toHaveCount(1);

  // The edited text, both lines, is what's delivered.
  await chat(page).getByRole("button", { name: "Stop" }).click();
  await expect(queued(page)).toHaveCount(0);
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText(/echo: one more\s+second line/);
  await expect(chat(page).getByText("two", { exact: true })).toHaveCount(0);
});

test("a blank edit can't be saved; Discard and Esc leave the entry as it was", async ({ page }) => {
  const space = await busySpace(page);
  await queue(page, space.id, "keep me");
  await page.goto(`/s/${space.id}`);
  await head(page).click();
  await rows(page).nth(0).getByRole("button", { name: "Edit" }).click();
  await edit(page).fill("   \n ");
  await expect(queued(page).getByRole("button", { name: "Save" })).toBeDisabled();
  await edit(page).press("Control+Enter");
  await expect(edit(page)).toBeVisible();
  await queued(page).getByRole("button", { name: "Discard" }).click();
  await expect(edit(page)).toHaveCount(0);
  await expect(rows(page).nth(0)).toHaveText("You: “keep me”");
  await page.reload();
  await head(page).click();
  await expect(rows(page).nth(0)).toHaveText("You: “keep me”");
});

test("a reload keeps the queue (collapsed, its count, its order, an edit); a second tab sees changes live", async ({
  page,
  context,
}) => {
  const space = await busySpace(page);
  const ids = [];
  for (const t of ["alpha", "beta", "gamma"]) ids.push(await queue(page, space.id, t));
  await page.goto(`/s/${space.id}`);
  await expect(count(page)).toHaveText("3");

  const other = await context.newPage();
  await other.goto(`/s/${space.id}`);
  await head(other).click();
  await expect(rows(other)).toHaveText(["You: “alpha”", "You: “beta”", "You: “gamma”"]);

  await head(page).click();
  await rows(page).nth(1).getByRole("button", { name: "Edit" }).click();
  await edit(page).fill("beta, edited");
  await edit(page).press("Control+Enter");
  await rows(page).nth(2).getByRole("button", { name: "Cancel" }).click();
  await expect(rows(other)).toHaveText(["You: “alpha”", "You: “beta, edited”"]);
  await expect(count(other)).toHaveText("2");

  await page.reload();
  await expect(count(page)).toHaveText("2");
  await expect(head(page)).toHaveAttribute("aria-expanded", "false");
  await head(page).click();
  await expect(rows(page)).toHaveText(["You: “alpha”", "You: “beta, edited”"]);
  await other.close();
});

test("a long queue scrolls past about 5 entries; each stays reachable, and a long entry edits whole", async ({
  page,
}, info) => {
  const space = await busySpace(page);
  const long = `a long message ${"that keeps going and going ".repeat(25)}the end`;
  for (let i = 1; i <= 9; i++) await queue(page, space.id, i === 7 ? long : `entry ${i}`);
  await page.goto(`/s/${space.id}`);
  await expect(count(page)).toHaveText("9");
  await head(page).click();
  const list = queued(page).locator(".ms-queue-entries");
  await expect(rows(page)).toHaveCount(9);
  expect(await list.evaluate((el) => el.scrollHeight > el.clientHeight)).toBe(true);
  // About 5 rows show; the message box stays in the window.
  const rowH = (await rows(page).nth(0).boundingBox())?.height ?? 0;
  const listH = (await list.boundingBox())?.height ?? 0;
  expect(listH / rowH).toBeGreaterThan(4);
  expect(listH / rowH).toBeLessThan(7);
  await expect(box(page)).toBeInViewport();
  await page.screenshot({ path: info.outputPath("long-queue.png") });

  // The last entry scrolls into reach and cancels.
  await rows(page).nth(8).getByRole("button", { name: "Cancel" }).click();
  await expect(count(page)).toHaveText("8");

  // The long entry, one line in the list, opens whole in a box whose Save is in view.
  await expect(rows(page).nth(6).locator(".ms-row-text")).toHaveAttribute("title", long);
  await rows(page).nth(6).getByRole("button", { name: "Edit" }).click();
  await expect(edit(page)).toHaveValue(long);
  const save = queued(page).getByRole("button", { name: "Save" });
  await expect(save).toBeInViewport();
  await expect(box(page)).toBeInViewport();
  await page.screenshot({ path: info.outputPath("long-entry-editing.png") });
  await edit(page).press("End");
  await page.keyboard.type(", edited");
  await save.click();
  await expect(rows(page).nth(6).locator(".ms-row-text")).toHaveAttribute("title", `${long}, edited`);
  // The page itself never scrolls.
  expect(await page.evaluate(() => document.documentElement.scrollHeight <= window.innerHeight)).toBe(true);
});

test("another agent's message waits under its space's name, linked; it edits and cancels like yours", async ({
  page,
}, info) => {
  const space = await busySpace(page, "Target");
  const sibling = await createSpace(page, "Sender");
  await page.goto(`/s/${space.id}`);
  expect(
    (
      await prompt(
        page,
        sibling.id,
        `mcp message_agent ${JSON.stringify({ spaceId: space.id, text: "ping from sibling" })}`,
      )
    ).ok(),
  ).toBe(true);
  await expect(count(page)).toHaveText("1");
  await head(page).click();
  await expect(rows(page)).toHaveText([`${sibling.name}: “ping from sibling”`]);
  await page.screenshot({ path: info.outputPath("other-agent.png") });
  await rows(page).nth(0).getByRole("button", { name: "Edit" }).click();
  await edit(page).fill("ping, edited by you");
  await edit(page).press("Control+Enter");
  await expect(rows(page)).toHaveText([`${sibling.name}: “ping, edited by you”`]);
  await rows(page).nth(0).getByRole("link", { name: sibling.name }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${sibling.id}`));
});

test("server: the queue streams as a `queue` event; PATCH and DELETE refuse what isn't waiting, blank text and cross-site requests", async ({
  page,
}) => {
  const space = await busySpace(page);
  const other = await busySpace(page, "Other");
  const a = await queue(page, space.id, "a");
  const b = await queue(page, space.id, "b");
  const foreign = await queue(page, other.id, "not yours");
  const entry = (id: string, e: string) => `/api/spaces/${id}/agent/queue/${e}`;

  // The stream sends the queue as it is now.
  await page.goto("/");
  const firstQueue = await page.evaluate(
    (url) =>
      new Promise<unknown>((resolve) => {
        const es = new EventSource(url);
        es.onmessage = (m) => {
          const event = JSON.parse(m.data);
          if (event.type === "queue") {
            es.close();
            resolve(event.entries);
          }
        };
      }),
    `/api/spaces/${space.id}/agent/events`,
  );
  expect(firstQueue).toEqual([
    { id: a, kind: "user", text: "a" },
    { id: b, kind: "user", text: "b" },
  ]);

  expect((await page.request.patch(entry(space.id, a), { data: { text: "  " } })).status()).toBe(400);
  expect((await page.request.patch(entry(space.id, a), { data: {} })).status()).toBe(400);
  expect((await page.request.patch(entry(space.id, "nope"), { data: { text: "x" } })).status()).toBe(404);
  expect((await page.request.delete(entry(space.id, "nope"))).status()).toBe(404);
  // Another space's entry can't be reached through this space.
  expect((await page.request.patch(entry(space.id, foreign), { data: { text: "x" } })).status()).toBe(404);
  expect((await page.request.delete(entry(space.id, foreign))).status()).toBe(404);
  // A cross-site body-less DELETE is refused (a cross-site JSON PATCH needs a CORS preflight, which fails anyway).
  const evil = { origin: "https://evil.example" };
  expect((await page.request.delete(entry(space.id, a), { headers: evil })).status()).toBe(403);
  // A space with no agent has no queue to change.
  const idle = await createSpace(page, "No agent");
  expect((await page.request.delete(entry(idle.id, a))).status()).toBeGreaterThanOrEqual(400);
  expect((await page.request.delete(entry("unknown-space", a))).status()).toBe(404);

  expect((await page.request.patch(entry(space.id, a), { data: { text: "a2" } })).status()).toBe(204);
  expect((await page.request.delete(entry(space.id, b))).status()).toBe(204);
  expect((await page.request.delete(entry(space.id, b))).status()).toBe(404);

  // Once delivered, an entry can't be edited or cancelled.
  expect((await page.request.post(`/api/spaces/${space.id}/agent/cancel`)).status()).toBe(204);
  await expect.poll(() => agentState(page, space.id)).toBe("idle");
  expect((await page.request.patch(entry(space.id, a), { data: { text: "late" } })).status()).toBe(404);
  expect((await page.request.delete(entry(space.id, a))).status()).toBe(404);
  await page.goto(`/s/${space.id}`);
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("echo: a2");
  await expect(queued(page)).toHaveCount(0);
  await page.request.post(`/api/spaces/${other.id}/agent/cancel`);
});

test("a sender's name shows whole when its row has room for it", async ({ page }, info) => {
  const space = await busySpace(page, "Target");
  const sibling = await createSpace(page, "Sender");
  await queue(page, space.id, "two");
  expect(
    (await prompt(page, sibling.id, `mcp message_agent ${JSON.stringify({ spaceId: space.id, text: "hi" })}`)).ok(),
  ).toBe(true);
  await page.goto(`/s/${space.id}`);
  await expect(count(page)).toHaveText("2");
  await head(page).click();
  await expect(rows(page)).toHaveText(["You: “two”", `${sibling.name}: “hi”`]);
  await page.screenshot({ path: info.outputPath("senders.png") });
  // Both rows are short, far narrower than the queue, so nothing in them needs cutting.
  for (const row of await rows(page).all()) {
    const cut = await row.locator(".ms-queue-from").evaluate((el) => el.scrollWidth > el.clientWidth);
    expect(cut, `sender cut in "${await row.textContent()}"`).toBe(false);
  }
});

test("a long sender gives way to a short message, which shows whole; with a long message too, both show some", async ({
  page,
}, info) => {
  const space = await busySpace(page, "Target");
  const sibling = await createSpace(page, `Sender with a very long space name that goes on ${"and on ".repeat(12)}`);
  for (const text of ["ok", `a long message ${"that keeps going ".repeat(20)}`])
    expect(
      (await prompt(page, sibling.id, `mcp message_agent ${JSON.stringify({ spaceId: space.id, text })}`)).ok(),
    ).toBe(true);
  await page.goto(`/s/${space.id}`);
  await expect(count(page)).toHaveText("2");
  await head(page).click();
  await expect(rows(page)).toHaveCount(2);
  await page.screenshot({ path: info.outputPath("long-sender.png") });
  const widths = (i: number) =>
    rows(page)
      .nth(i)
      .evaluate((row) => {
        const box = (s: string) => row.querySelector(s) as HTMLElement;
        const [from, text, line] = [box(".ms-queue-from"), box(".ms-queue-text"), box(".ms-row-text")];
        return {
          from: from.clientWidth,
          fromCut: from.scrollWidth > from.clientWidth,
          textCut: text.scrollWidth > text.clientWidth,
          text: text.clientWidth,
          overflow: line.scrollWidth > line.clientWidth,
        };
      });
  const short = await widths(0);
  expect(short.fromCut).toBe(true);
  expect(short.textCut).toBe(false);
  expect(short.from).toBeGreaterThan(20);
  expect(short.overflow).toBe(false);
  const long = await widths(1);
  expect(long.overflow).toBe(false);
  expect(long.from).toBeGreaterThan(20);
  expect(long.text).toBeGreaterThan(20);
});
