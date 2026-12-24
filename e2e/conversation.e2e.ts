import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST, SPEECH } from "../playwright.config";

test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host and speech of playwright.config.ts's server");
test.use({
  launchOptions: { args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] },
  permissions: ["microphone"],
});
test.describe.configure({ mode: "serial" });
test.afterAll(() => rmSync(join(SPEECH, "said.txt"), { force: true }));

/** What the fake speech recognition makes of the next recordings. */
const willHear = (text: string) => writeFileSync(join(SPEECH, "said.txt"), text);

const mode = (page: Page) => page.getByRole("dialog", { name: /^Conversation with/ });
const big = (page: Page) => mode(page).locator(".ms-talk-main");
const spoken = (page: Page) => page.evaluate(() => (window as unknown as { said: string[] }).said.join("\n"));
const shot = (page: Page, name: string) =>
  page.screenshot({ path: test.info().outputPath(`shot-${test.info().project.name}-${name}.png`) });

/** Waits for the microphone, lets it record a moment and taps: it sends. */
async function say(page: Page, text: string) {
  willHear(text);
  await expect(big(page)).toHaveAttribute("data-phase", "listening", { timeout: 15_000 });
  await page.waitForTimeout(700);
  await big(page).click();
}

/** A new space on the fake host, in conversation mode, with the browser's voice replaced by a list of what it was given. */
async function open(page: Page, embed = false) {
  await page.addInitScript(() => {
    const said: string[] = [];
    Object.assign(window, { said });
    Object.defineProperty(window, "speechSynthesis", {
      value: {
        getVoices: () => [],
        cancel: () => {},
        speak: (u: SpeechSynthesisUtterance) => {
          said.push(u.text);
          setTimeout(() => u.onend?.(new Event("end") as SpeechSynthesisEvent), 100);
        },
      },
    });
  });
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Talk ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/s/${id}${embed ? "?embed=1" : ""}`);
  await page.getByRole("button", { name: "Conversation mode" }).click();
  await expect(mode(page)).toBeVisible();
}

test("talk, hear the reply without its Markdown, and the microphone opens again", async ({ page }) => {
  await open(page);
  await expect(big(page)).toHaveAttribute("data-phase", "listening");
  await shot(page, "listening");
  await say(page, "read **this** in src/web/notes.md please");
  await expect.poll(() => spoken(page), { timeout: 20_000 }).toContain("read this in notes.md please");
  await expect(big(page)).toHaveAttribute("data-phase", "listening", { timeout: 15_000 });
  await shot(page, "after-reply");
  if (test.info().project.name === "tablet") {
    await page.setViewportSize({ width: 850, height: 900 });
    await shot(page, "850");
  }
  await page.keyboard.press("Escape");
  await expect(mode(page)).toHaveCount(0);
});

test("a permission is read out, and only the whole phrase allows it", async ({ page }) => {
  await open(page);
  await say(page, "tool");
  await expect.poll(() => spoken(page), { timeout: 20_000 }).toContain("Permission needed");
  await expect(big(page)).toContainText("Answer, then tap", { timeout: 15_000 });
  await expect(big(page)).toContainText("Permission needed");
  await shot(page, "permission");
  await say(page, "yes go on");
  await expect.poll(() => spoken(page)).toContain("I didn't get that");
  await say(page, "Approve permission.");
  await expect.poll(() => spoken(page)).toContain("Allowed.");
});

test("a question is read with its numbered options and answered by number", async ({ page }) => {
  await open(page);
  const questions = [
    { question: "Which database?", header: "Database", options: [{ label: "Postgres" }, { label: "SQLite" }] },
  ];
  await say(page, `ask user ${JSON.stringify({ questions })}`);
  await expect.poll(() => spoken(page), { timeout: 20_000 }).toContain("Option 2: SQLite");
  await say(page, "two");
  await expect.poll(() => spoken(page), { timeout: 20_000 }).toContain('"Which database?":"SQLite"');
});

test("a failed recognition is said, and a tap tries again; cancel shuts the microphone", async ({ page }) => {
  await open(page, true);
  await page.route("**/api/speech/transcribe", (route) => route.fulfill({ status: 500, json: { error: "no" } }), {
    times: 1,
  });
  await say(page, "once more");
  await expect(big(page)).toHaveAttribute("data-phase", "failed");
  await expect.poll(() => spoken(page)).toContain("Tap to try again");
  await shot(page, "failed");
  await big(page).click();
  await expect.poll(() => spoken(page), { timeout: 20_000 }).toContain("once more");
  await expect(big(page)).toHaveAttribute("data-phase", "listening", { timeout: 15_000 });
  await mode(page).getByRole("button", { name: "Discard" }).click();
  await expect(big(page)).toContainText("Tap to talk");
  await page.waitForTimeout(2500);
  await expect(big(page)).toHaveAttribute("data-phase", "waiting");
});
