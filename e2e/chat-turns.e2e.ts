import { expect, type Locator, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The look of turns (task 506): no box around a turn, your message and the answer in bubbles, the steps in a narrow column beside
// what was said along the way, the final answer on a bright sheet, and a group apart for what you didn't start.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", {
    data: {
      // Unlike a time stamp, never the same in two widths running at once.
      name: `${name} ${crypto.randomUUID().slice(0, 8)}`,
      ...(parentId && { parentId }),
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  const space = (await res.json()) as { id: string };
  // The fake host counts as another machine, whose agents are "Chat only": they can't message or report by themselves.
  expect((await page.request.put(`/api/space-levels/${space.id}`, { data: { level: "full" } })).ok()).toBe(true);
  return space.id;
}
async function send(page: Page, id: string, text: string) {
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
}
async function prompt(page: Page, id: string, text: string) {
  await send(page, id, text);
  await expect.poll(() => stateOf(page, id)).toBe("idle");
}
const stateOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
/** A turn as the fake agent plays it: each text a reply, 0 a tool call, null a wait. */
const turn = (...steps: (string | 0 | null)[]) => `turn ${JSON.stringify(steps)}`;
const boxed = (color: string, title: string, body: string) =>
  `<div style="border-left:4px solid var(--sc-${color});background:var(--panel);padding:8px 12px;margin:8px 0"><span style="color:var(--sc-${color});font-weight:bold">${title}</span><br>${body}</div>`;

const rect = async (locator: Locator) => {
  const found = await locator.boundingBox();
  if (!found) throw new Error("not drawn");
  return found;
};

test("your message, the steps beside what was said, and the answer in its bubble", async ({ page }, info) => {
  const id = await newSpace(page, "Turns");
  const child = await newSpace(page, "Garden", id);
  await prompt(page, id, turn("I'll sort it first.", 0, 0, "Sorted. Checking the leeks.", 0, "The list is sorted."));
  await prompt(page, child, 'mcp report {"text":"The tomatoes are planted."}');
  // The report starts the parent's turn a moment later; wait for it, or your next message can get there first.
  await page.goto(`/s/${id}`);
  await expect(chat(page).locator(".ms-chat-turn-aside")).toBeVisible({ timeout: 20_000 });
  await expect.poll(() => stateOf(page, id)).toBe("idle");
  await prompt(page, id, turn(0, "Coconut milk works, so I swapped it.", 0));
  for (const [name, size] of [
    ["desktop", { width: 1280, height: 1000 }],
    ["phone", { width: 390, height: 844 }],
  ] as const) {
    await page.setViewportSize(size);
    await page.addInitScript(() => localStorage.setItem("ms.collapseToolCalls", "1"));
    await page.goto(`/s/${id}`);
    const turns = chat(page).locator(".ms-chat-turn");
    await expect(turns).toHaveCount(3);
    const first = turns.first();
    await expect(first).toHaveCSS("border-top-width", "0px");
    // Your message is a filled bubble at the right (task 532).
    const yours = first.locator(".ms-chat-user");
    await expect(yours).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    const [mine, turnBox] = [await rect(yours), await rect(first)];
    expect(mine.x - turnBox.x).toBeGreaterThan(40);
    // Only the last thing said is on the sheet; what came before is gray.
    const said = first.locator(".ms-chat-agent");
    await expect(said).toHaveCount(3);
    await expect(first.locator(".ms-chat-answer")).toHaveText("The list is sorted.");
    await expect(said.first()).not.toHaveCSS("color", await said.last().evaluate((e) => getComputedStyle(e).color));
    // The steps are beside what was said after them, or over it where the chat is narrow.
    const [steps, after] = [await rect(first.locator(".ms-tool-group").first()), await rect(said.nth(1))];
    if (name === "desktop") {
      expect(steps.x + steps.width).toBeLessThanOrEqual(after.x);
      expect(Math.abs(steps.y - after.y)).toBeLessThan(steps.height);
    } else expect(steps.y + steps.height).toBeLessThanOrEqual(after.y);
    // Steps after the last text leave it the answer.
    await expect(turns.last().locator(".ms-chat-answer")).toHaveText("Coconut milk works, so I swapped it.");
    // What another agent started is a group of its own, striped, with its reply in it.
    const aside = chat(page).locator(".ms-chat-turn-aside");
    await expect(aside).toHaveCount(1);
    await expect(aside).toHaveCSS("background-image", /repeating-linear-gradient/);
    await expect(aside.locator(".ms-chat-user")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`turns-${name}.png`) });
  }
  // Opened steps take the whole width.
  await page.setViewportSize({ width: 1280, height: 1000 });
  const group = chat(page).locator(".ms-chat-turn").first().locator(".ms-tool-group").first();
  await group.getByRole("button").first().click();
  expect((await rect(group)).width).toBeGreaterThan(400);
  // With timestamps on, each turn has its time just over it (task 505).
  await page.evaluate(() => localStorage.setItem("ms.showTimestamps", "1"));
  await page.reload();
  await expect(chat(page).locator(".ms-chat-turn > .ms-time")).toHaveCount(3);
});

test("a running turn has no sheet until it ends", async ({ page }) => {
  const id = await newSpace(page, "Running");
  await prompt(page, id, turn("Done before."));
  await send(page, id, turn("Looking at it now.", 0, null));
  await page.goto(`/s/${id}`);
  const last = chat(page).locator(".ms-chat-turn").last();
  await expect(last.getByRole("status")).toHaveText("Working…");
  await expect(last.locator(".ms-chat-agent")).toHaveText("Looking at it now.");
  await expect(last.locator(".ms-chat-answer")).toHaveCount(0);
  await expect(chat(page).locator(".ms-chat-answer")).toHaveText("Done before.");
  expect((await page.request.post(`/api/spaces/${id}/agent/cancel`)).ok()).toBe(true);
  await expect(last.locator(".ms-chat-answer")).toHaveText("Looking at it now.");
});

test("what an agent styles can be read on the sheet in every color scheme", async ({ page }, info) => {
  const id = await newSpace(page, "Sheet");
  const colors = ["red", "amber", "green", "cyan", "blue", "violet", "pink", "slate"];
  const reply = [
    "## A heading",
    boxed("green", "HEADING", "Text."),
    colors.map((c) => `<span style="color:var(--sc-${c})">${c}</span>`).join(" "),
    '<span class="ok">ok</span> <span class="bad">bad</span> <span class="warn">warn</span> <span class="muted">muted</span> <mark>marked</mark> <span style="color:var(--muted)">quiet</span> <span style="color:#fff">white</span>',
    "| Aisle | Item |\n| --- | --- |\n| 1 | `leeks` |",
    "- [a link](https://example.com)",
    "```\nprint-list --by aisle\n```",
    `<pre><span class="ok">passed</span> <span class="muted">skipped</span> <span style="color:var(--sc-blue)">blue</span></pre>`,
  ].join("\n\n");
  await prompt(page, id, turn(reply));
  await page.goto(`/s/${id}`);
  for (const scheme of ["swiss", "ember", "graphite", "moss", "paper"]) {
    await page.evaluate((s) => localStorage.setItem("meatspace.look", JSON.stringify({ scheme: s })), scheme);
    await page.reload();
    const sheet = chat(page).locator(".ms-chat-answer");
    await expect(sheet).toContainText("marked");
    // The least contrast of any text on the sheet against what's painted behind it.
    const worst = await sheet.evaluate((root) => {
      const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
      if (!canvas) throw new Error("no canvas");
      const over = (layers: string[]) => {
        canvas.clearRect(0, 0, 1, 1);
        for (const color of layers) {
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
        }
        const [r = 0, g = 0, b = 0] = canvas.getImageData(0, 0, 1, 1).data;
        return [r, g, b].reduce((sum, v, i) => {
          const c = v / 255;
          return sum + [0.2126, 0.7152, 0.0722][i]! * (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
        }, 0.05);
      };
      let least = { ratio: 21, text: "" };
      for (const el of root.querySelectorAll("*")) {
        const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent?.trim());
        if (!text) continue;
        const behind: string[] = [];
        for (let e: Element | null = el; e; e = e.parentElement) behind.unshift(getComputedStyle(e).backgroundColor);
        const [a, b] = [over([...behind, getComputedStyle(el).color]), over(behind)];
        const ratio = Math.max(a, b) / Math.min(a, b);
        if (ratio < least.ratio) least = { ratio, text: el.textContent ?? "" };
      }
      return least;
    });
    expect(worst.ratio, `${scheme}: "${worst.text}"`).toBeGreaterThan(3.5);
    await page.screenshot({ path: info.outputPath(`sheet-${scheme}.png`) });
  }
});
