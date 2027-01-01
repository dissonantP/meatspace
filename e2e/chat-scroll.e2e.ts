import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Scrolled up, what you're reading stays where it is, whatever arrives or changes (task 513).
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
  const space = (await res.json()) as { id: string };
  // The fake host counts as another machine, whose agents are "Chat only": they can't message or report by themselves.
  expect((await page.request.put(`/api/space-levels/${space.id}`, { data: { level: "full" } })).ok()).toBe(true);
  return space;
}
const stateOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
const send = async (page: Page, id: string, text: string) =>
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
async function prompt(page: Page, id: string, text: string) {
  await send(page, id, text);
  await expect.poll(() => stateOf(page, id), { timeout: 20_000 }).toBe("idle");
}
const turn = (...steps: (string | 0 | null)[]) => `turn ${JSON.stringify(steps)}`;
const text = (title: string) => [`## ${title}`, "One line about the beds.", "Another about the frost."].join("\n\n");

/** A space with a chat long enough to scroll, and more than is drawn at first. */
async function longChat(page: Page, turns: number) {
  const parent = await newSpace(page, "Scroll");
  for (let n = 0; n < turns; n++) await prompt(page, parent.id, turn(0, text(`Note ${n}`), 0, `Done ${n}.`));
  return parent.id;
}
const log = (page: Page) => chat(page).locator(".ms-chat-log");
const fromBottom = (page: Page) => log(page).evaluate((e) => e.scrollHeight - e.scrollTop - e.clientHeight);
/** Where the heading is on the screen. */
const at = async (page: Page, title: string) => {
  const heading = chat(page).getByRole("heading", { name: title, exact: true });
  return ((await heading.count()) && (await heading.boundingBox())?.y) || Number.NaN;
};
/** Scrolls up to put a heading at the top of the log, and says where it then is. */
async function readAt(page: Page, title: string) {
  await chat(page)
    .getByRole("heading", { name: title, exact: true })
    .evaluate((h) => {
      const box = h.closest(".ms-chat-log") as HTMLElement;
      box.scrollTop += h.getBoundingClientRect().top - box.getBoundingClientRect().top - 8;
    });
  await page.waitForTimeout(200);
  return at(page, title);
}
const holds = async (page: Page, title: string, y: number, when: string) => {
  await page.waitForTimeout(300);
  expect(Math.abs((await at(page, title)) - y), when).toBeLessThan(2);
};

test("scrolled up, what's in view stays put through everything that arrives", async ({ page }) => {
  test.setTimeout(150_000);
  const id = await longChat(page, 14);
  const child = await newSpace(page, "Shed", id);
  await prompt(page, child.id, "hello");
  await page.addInitScript(() => localStorage.setItem("ms.collapseToolCalls", "1"));
  await page.goto(`/s/${id}`);
  await expect(chat(page).locator(".ms-chat-answer").last()).toHaveText("Done 13.");
  await expect.poll(() => fromBottom(page)).toBeLessThan(2);

  // The oldest turns drawn, which new runs would push out of what's drawn.
  const first = (await chat(page).locator("h2").first().textContent()) ?? "";
  for (const title of [first, "Note 11"]) {
    const y = await readAt(page, title);
    await prompt(page, id, turn(0, text(`More after ${title}`), 0, 0, `Done after ${title}.`));
    await expect(chat(page).getByText(`Done after ${title}.`).first()).toBeAttached();
    await holds(page, title, y, "a turn's replies, its steps folding, its end");
  }
  const y = await readAt(page, "Note 12");
  await prompt(page, child.id, `mcp message_agent ${JSON.stringify({ spaceId: id, text: text("From the shed") })}`);
  await expect.poll(() => stateOf(page, id)).toBe("idle");
  await expect(chat(page).getByRole("heading", { name: "From the shed" }).first()).toBeAttached();
  await holds(page, "Note 12", y, "an agent's message");
  const ask = {
    questions: [{ question: "Which bed?", header: "Bed", options: [{ label: "North" }, { label: "South" }] }],
  };
  await send(page, id, `ask user ${JSON.stringify(ask)}`);
  await expect(chat(page).getByText("Which bed?").first()).toBeAttached();
  await holds(page, "Note 12", y, "a question card");
});

test("at the bottom it follows, and coming back to it follows again", async ({ page }) => {
  test.setTimeout(90_000);
  const id = await longChat(page, 6);
  await page.goto(`/s/${id}`);
  await expect.poll(() => fromBottom(page)).toBeLessThan(2);
  await prompt(page, id, turn(0, text("Newer"), "Newer done."));
  await expect(chat(page).getByRole("heading", { name: "Newer" })).toBeInViewport();
  await expect.poll(() => fromBottom(page)).toBeLessThan(2);
  // Sending scrolls to what you sent, from wherever you were.
  await readAt(page, "Note 2");
  const box = chat(page).getByRole("textbox", { name: "Message" });
  await box.fill("sent from up here");
  await box.press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-user").last()).toBeInViewport();
  await expect.poll(() => fromBottom(page)).toBeLessThan(2);
  await readAt(page, "Note 2");
  await log(page).evaluate((e) => {
    e.scrollTop = e.scrollHeight;
  });
  await prompt(page, id, turn(0, text("Newest"), "Newest done."));
  await expect.poll(() => fromBottom(page)).toBeLessThan(2);
});
