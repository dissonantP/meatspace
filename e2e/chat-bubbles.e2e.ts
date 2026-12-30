import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Locator, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Chat bubbles (task 532): in every reply theme your message and the answer are told apart, in dark and light.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");
const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const PARTS = '```openui\nroot = Board([a])\na = Figure("4 of 6 done.", "Nothing needs you.", "good")\n```';

async function replied(page: Page) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `Bubbles ${crypto.randomUUID().slice(0, 8)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  const { id } = (await res.json()) as { id: string };
  // The fake agent says what a file holds, so your own message doesn't carry the block.
  const file = join(FAKE_FOLDER, `bubbles-${id}.md`);
  writeFileSync(file, PARTS);
  const mixed = join(FAKE_FOLDER, `bubbles-mixed-${id}.md`);
  writeFileSync(mixed, `Here is where it stands.\n\n${PARTS}`);
  for (const text of ["reply with The list is sorted.", `cat ${file}`, `cat ${mixed}`]) {
    expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
    await expect
      .poll(async () => ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state)
      .toBe("idle");
  }
  return id;
}

/** How a bubble is drawn: its ground, and whether it's rounded. */
const look = (bubble: Locator) =>
  bubble.evaluate((e) => {
    const s = getComputedStyle(e);
    return { ground: s.backgroundColor, round: Number.parseFloat(s.borderTopLeftRadius) > 0 };
  });

test("your message and the answer are told apart in every theme, dark and light", async ({ page }) => {
  const id = await replied(page);
  // One of the user's own, with a ground close to the page's.
  const pair = (light: string, dark: string) => [light, dark];
  const spec = {
    colors: {
      ground: pair("#f7f5f0", "#0b0b0b"),
      tile: pair("#efede6", "#161616"),
      ink: pair("#1b1a17", "#f2f0e8"),
      dim: pair("#575348", "#a9a498"),
      line: pair("#d8d4c8", "#34342f"),
      main: pair("#7a3b8f", "#d79bea"),
      ok: pair("#2f6b2a", "#8fd486"),
      now: pair("#7d5600", "#f0c24b"),
      bad: pair("#a3271f", "#ff9a8f"),
    },
  };
  // The theme is one setting for the whole server, which other tests share: this page alone is told of another.
  let theme = "now";
  await page.route("**/api/settings/replies", async (route) => {
    const response = await route.fetch();
    const made = [{ id: "custom-bubble-test", name: "Bubble test", spec }];
    await route.fulfill({ response, json: { ...(await response.json()), theme, themes: made } });
  });
  const themes = ["now", "none", "board", "calm", "zine", "terminal", "candy", "dials", "custom-bubble-test"];
  for (theme of themes) {
    for (const scheme of ["swiss", "paper"]) {
      await page.goto(`/s/${id}`);
      await page.evaluate((s) => localStorage.setItem("meatspace.look", JSON.stringify({ scheme: s })), scheme);
      await page.reload();
      const root = page.locator("html");
      if (theme !== "now")
        await expect(root).toHaveAttribute("data-reply-theme", theme.startsWith("custom-") ? "custom" : theme);
      const answers = chat(page).locator(".ms-chat-answer");
      await expect(answers).toHaveCount(3);
      await expect(chat(page).locator(".ms-parts")).toHaveCount(2);
      const yours = chat(page).locator(".ms-chat-user").first();
      await expect(yours).toBeVisible();
      const you = await look(yours);
      for (const [i, answer] of (await answers.all()).entries()) {
        const it = await look(answer);
        const where = `${theme} ${scheme} answer ${i}`;
        // Candy's and Terminal's own tiles are the ground of a reply that's only parts.
        if (i === 1 && (theme === "candy" || theme === "terminal")) continue;
        expect(it.ground, where).not.toBe(you.ground);
        expect(it.ground, `${where} has a ground`).not.toBe("rgba(0, 0, 0, 0)");
        expect(it.round && you.round, `${where} is rounded`).toBe(true);
      }
      // Yours is at the right, the answer at the left.
      const [mine, theirs] = [await yours.boundingBox(), await answers.first().boundingBox()];
      expect(mine && theirs && mine.x > theirs.x, `${theme} ${scheme} sides`).toBe(true);
    }
  }
});
