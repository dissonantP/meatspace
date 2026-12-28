import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Turns are told apart by a bubble each, and your messages from the agent's by their side and fill (tasks 252, 504).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `${name} ${Date.now().toString(36)}`,
      ...(parentId && { parentId }),
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
async function prompt(page: Page, id: string, text: string) {
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
  await expect.poll(() => stateOf(page, id)).toBe("idle");
}
const stateOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
const box = (color: string, title: string, body: string) =>
  `<div style="border-left:4px solid var(--sc-${color});background:var(--panel);padding:8px 12px"><b style="color:var(--sc-${color})">${title}</b><br>${body}</div>`;

test("each turn is a bubble with a gap to the next, and your messages stand apart", async ({ page }, info) => {
  const id = await newSpace(page, "Turns");
  const child = await newSpace(page, "Garden", id);
  await prompt(
    page,
    id,
    `reply with ${box("green", "ALL SET", "The shopping list is sorted by aisle.")}\n\nNothing else to do.`,
  );
  await prompt(
    page,
    id,
    `reply with Agreed, one list is simpler.\n\n${box("red", "GOING AWAY", "The second list")}\n\n${box("green", "INSTEAD", "One list, sorted by aisle")}`,
  );
  await prompt(page, child, 'mcp report {"text":"The tomatoes are planted."}');
  await expect.poll(() => stateOf(page, id)).toBe("idle");
  await prompt(page, id, "read and run");
  await prompt(page, id, "read and run");
  for (const [name, size] of [
    ["desktop", { width: 1280, height: 1000 }],
    ["phone", { width: 344, height: 882 }],
  ] as const) {
    await page.setViewportSize(size);
    await page.goto(`/s/${id}`);
    const turns = chat(page).locator(".ms-chat-turn");
    await expect(turns).toHaveCount(5);
    await expect(turns.first()).toHaveCSS("border-top-width", "1px");
    await expect(turns.first()).toHaveCSS("border-top-left-radius", "10px");
    const [above, below] = [await turns.first().boundingBox(), await turns.nth(1).boundingBox()];
    if (!above || !below) throw new Error("the turns aren't drawn");
    expect(below.y - above.y - above.height).toBeGreaterThan(0);
    // Your message is at the right of its turn; the agent's text starts at the left.
    const turn = await turns.nth(1).boundingBox();
    const yours = await turns.nth(1).locator(".ms-chat-user").boundingBox();
    const agents = await turns.nth(1).locator(".ms-chat-agent").first().boundingBox();
    if (!turn || !yours || !agents) throw new Error("the second turn isn't drawn");
    expect(yours.x).toBeGreaterThan(agents.x);
    expect(turn.x + turn.width - (yours.x + yours.width)).toBeLessThan(yours.x - turn.x);
    // Another agent's report and its steps are striped (task 465); what's written to you isn't (task 470), nor yours.
    const theirs = chat(page).locator(".ms-chat-agents");
    await expect(theirs).toHaveCount(1);
    await expect(theirs).toHaveCSS("background-image", /repeating-linear-gradient/);
    await expect(theirs.locator(".ms-chat-agent")).toHaveCount(0);
    await expect(turns.first().locator(".ms-chat-agents")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`turns-${name}.png`) });
  }
  // What's written to you is boxed too (task 477), and with timestamps on each turn has its time just over its
  // bubble (task 505), none inside.
  await page.evaluate(() => localStorage.setItem("ms.showTimestamps", "1"));
  await page.reload();
  await expect(chat(page).locator(".ms-chat-turn > .ms-chat-agent").first()).toHaveCSS("border-top-width", "1px");
  const times = chat(page).locator(".ms-chat-column > .ms-time");
  await expect(times).toHaveCount(5);
  await expect(chat(page).locator(".ms-chat-turn .ms-time")).toHaveCount(0);
  const [first, time, second] = [
    await chat(page).locator(".ms-chat-turn").first().boundingBox(),
    await times.nth(1).boundingBox(),
    await chat(page).locator(".ms-chat-turn").nth(1).boundingBox(),
  ];
  if (!first || !time || !second) throw new Error("the time isn't drawn");
  expect(second.y - time.y - time.height).toBeLessThan(time.y - first.y - first.height);
  // While a turn runs, its bubble ends with the wait.
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "wait" } })).ok()).toBe(true);
  await expect(chat(page).locator(".ms-chat-turn").last().getByRole("status")).toHaveText("Working…");
  expect((await page.request.post(`/api/spaces/${id}/agent/cancel`)).ok()).toBe(true);
});
