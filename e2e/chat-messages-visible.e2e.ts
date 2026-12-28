import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Everything the agent writes to you stays in sight, where it was written; only the steps between fold (task 498).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

const said = (page: Page, text: string) => chat(page).locator(".ms-chat-agent", { hasText: text });

const ANSWER = "Yes, the nightly backup covers the photo folder. I'll check the last run too.";
const FINDING =
  "The last three runs skipped the videos: the job has a size limit that was meant for logs, so anything over 2 GB was left out without an error. I'm raising the limit and running it again, which takes a while.";
const LONG_FINDING = `${FINDING} Nothing that was already copied is affected, and the older copies are all still there.`;
const BOX =
  '<div style="border-left:4px solid var(--sc-amber);background:var(--panel);padding:8px 12px"><b style="color:var(--sc-amber)">ONE THING</b><br>The second disk is nearly full.</div>';
const calls = (n: number): 0[] => Array(n).fill(0);
const WORK = [
  ANSWER,
  ...calls(3),
  "Reading the job's log.",
  ...calls(2),
  "Checking the sizes.",
  ...calls(2),
  LONG_FINDING,
  ...calls(2),
  BOX,
  ...calls(2),
  "Running it again.",
  ...calls(2),
];

async function newSpace(page: Page, name: string) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `${name} ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
const stateOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
const prompt = async (page: Page, id: string, steps: (string | 0 | null)[]) =>
  expect(
    (
      await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: `turn ${JSON.stringify(steps)}` } })
    ).ok(),
  ).toBe(true);

test("every message stays in sight where it was written", async ({ page }, info) => {
  await page.addInitScript(() => localStorage.setItem("ms.collapseToolCalls", "1"));
  const id = await newSpace(page, "Backup");
  await prompt(page, id, [...WORK, "The videos are copied now.", ...calls(1)]);
  await expect.poll(() => stateOf(page, id)).toBe("idle");
  await page.goto(`/s/${id}`);
  await expect(said(page, "The videos are copied now.")).toBeVisible();
  for (const [name, size] of [
    ["laptop", { width: 1440, height: 900 }],
    ["unfolded", { width: 720, height: 850 }],
    ["folded", { width: 344, height: 882 }],
  ] as const) {
    await page.setViewportSize(size);
    await page.reload();
    await expect(said(page, "The videos are copied now.")).toBeVisible();
    await page.screenshot({ path: info.outputPath(`messages-${name}.png`) });
  }
  for (const text of [
    "covers the photo folder",
    "Reading the job's log.",
    "Checking the sizes.",
    "skipped the videos",
    "nearly full",
    "Running it again.",
  ])
    await expect(said(page, text)).toBeVisible();
  await expect(chat(page).locator(".ms-tool-group")).toHaveCount(7);
  await expect(chat(page).locator(".ms-tool")).toHaveCount(0);
});

test("nothing in sight moves when a running turn ends", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("ms.collapseToolCalls", "1"));
  const id = await newSpace(page, "Running");
  await prompt(page, id, [...WORK, null]);
  await page.goto(`/s/${id}`);
  const messages = chat(page).locator(".ms-chat-agent");
  await expect(messages.filter({ hasText: "nearly full" })).toBeVisible();
  await expect(chat(page).locator(".ms-chat-turn > .ms-chat-rows > .ms-tool")).toHaveCount(1);
  const running = await messages.allInnerTexts();
  expect(running).toHaveLength(6);
  expect((await page.request.post(`/api/spaces/${id}/agent/cancel`)).ok()).toBe(true);
  await expect.poll(() => stateOf(page, id)).toBe("idle");
  await expect(chat(page).getByRole("status")).toHaveCount(0);
  await expect(chat(page).locator(".ms-chat-turn > .ms-chat-rows > .ms-tool")).toHaveCount(0);
  expect(await messages.allInnerTexts()).toEqual(running);
});
