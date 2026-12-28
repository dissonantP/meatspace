import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The server's own streams are replaced by long scripted ones, so it needs no fake host of its own.
test.skip(!!process.env.MEATSPACE_E2E_URL, "creates spaces on the fake host of the server playwright.config.ts starts");

const TURNS = 200;

async function space(page: Page, name: string) {
  const created = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  const id = ((await created.json()) as { id: string }).id;
  await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "hi" } });
  return id;
}

/** A long chat as an event stream: your message and the agent's reply, `TURNS` times, then the session. */
function stream(label: string) {
  const data = (id: number, event: object) => `id: e:${id}\ndata: ${JSON.stringify(event)}\n\n`;
  const text = (role: string, t: string) => ({ kind: "message", role, content: [{ type: "text", text: t }] });
  let body = data(0, { type: "reset", epoch: "e" });
  for (let i = 0; i < TURNS; i++) {
    body += data(2 * i + 1, {
      type: "item",
      index: 2 * i,
      history: true,
      item: text("user", `${label} question ${i}`),
    });
    body += data(2 * i + 2, {
      type: "item",
      index: 2 * i + 1,
      history: true,
      item: text("agent", `${label} answer ${i}`),
    });
  }
  const session = {
    id: "s",
    title: "t",
    cwd: "/tmp",
    createdAt: "2026-01-01T00:00:00.000Z",
    mode: "auto",
    state: "idle",
  };
  return `${body}${data(2 * TURNS + 1, { type: "session", session })}`;
}

test("a long chat opens at the bottom with its newest part, loads earlier as you scroll up, and shows at once when opened again", async ({
  page,
}) => {
  const [a, b] = [await space(page, `Switch A ${Date.now()}`), await space(page, `Switch B ${Date.now()}`)];
  const asked: string[] = [];
  let release: (() => void) | undefined;
  await page.route(/\/agent\/events/, async (route) => {
    const url = route.request().url();
    asked.push(url);
    const own = url.includes(a) ? "A" : "B";
    // What it's resumed with, and held back: the chat must already be on screen.
    if (url.includes("lastEventId=")) {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return route.fulfill({ status: 200, contentType: "text/event-stream", body: ":nothing new\n\n" });
    }
    await route.fulfill({ status: 200, contentType: "text/event-stream", body: stream(own) });
  });

  await page.goto(`/s/${a}`);
  const log = page.locator(".ms-chat-log");
  const agent = log.locator(".ms-chat-agent");
  await expect(agent.last()).toHaveText(`A answer ${TURNS - 1}`);
  // Opens at the bottom, with only the newest part drawn.
  expect(await log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2)).toBe(true);
  const drawn = await agent.count();
  expect(drawn).toBeGreaterThan(0);
  expect(drawn).toBeLessThan(TURNS);

  // Scrolling up to the top draws earlier ones, and what you were reading stays where it is.
  const first = log.locator(".ms-chat-agent", { hasText: (await agent.first().textContent()) ?? "" });
  await log.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect.poll(() => agent.count()).toBeGreaterThan(drawn);
  const kept = await first.boundingBox();
  const top = await log.boundingBox();
  expect((kept?.y ?? 0) - (top?.y ?? 0)).toBeGreaterThan(0);

  // To another space and back: the chat is there at once, and only what's new is asked for.
  await page.evaluate((id) => {
    history.pushState({}, "", `/s/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, b);
  await expect(agent.last()).toHaveText(`B answer ${TURNS - 1}`);
  await page.evaluate((id) => {
    history.pushState({}, "", `/s/${id}`);
    dispatchEvent(new PopStateEvent("popstate"));
  }, a);
  await expect(agent.last()).toHaveText(`A answer ${TURNS - 1}`, { timeout: 1000 });
  // Polled: the composer can still be settling in the first frame.
  await expect.poll(() => log.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)).toBeLessThan(2);
  await expect.poll(() => asked.filter((u) => u.includes(a) && u.includes("lastEventId=e%3A")).length).toBe(1);
  release?.();
});
