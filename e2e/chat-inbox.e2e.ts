import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Reports, scheduled tasks and briefings in a parent's chat, and blocked subspaces answered in place (tasks 110-112).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const chip = (page: Page) => chat(page).locator(".ms-briefing-chip");

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `${name} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      ...(parentId && { parentId }),
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  return (await res.json()) as { id: string; name: string };
}
const prompt = async (page: Page, id: string, text: string) =>
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
const stateOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
/** Waits for the space's agent to be between turns, having started. */
const settled = (page: Page, id: string) => expect.poll(() => stateOf(page, id)).toBe("idle");

/** A parent and a child, both with agents; the parent's first turn, after the child's, starts its bookmark. */
async function family(page: Page) {
  const parent = await newSpace(page, "Parent");
  const child = await newSpace(page, "Child", parent.id);
  await prompt(page, child.id, "hi");
  await settled(page, child.id);
  await prompt(page, parent.id, "hi");
  await settled(page, parent.id);
  return { parent, child };
}

test("a child's report and a scheduled task's turn are compact rows in the parent's chat", async ({ page }, info) => {
  const { parent, child } = await family(page);
  await prompt(page, child.id, 'mcp report {"text":"Dock bar renders.\\n\\nTests pass (42)."}');
  const task = await page.request.post("/api/tasks", {
    data: {
      name: "Nightly check",
      spaceId: parent.id,
      schedule: "0 3 * * *",
      action: { kind: "prompt", text: "check the build" },
    },
  });
  expect(task.ok()).toBe(true);
  await page.goto(`/s/${parent.id}`);

  const report = chat(page).locator(".ms-inbox-row", { hasText: child.name });
  // Another agent's message is whole (task 509), and can be closed to its first line.
  await expect(report).toContainText("Tests pass (42).");
  await expect(chat(page).locator(".ms-chat-user", { hasText: "[Meatspace inbox" })).toHaveCount(0);
  await report.getByRole("button").first().click();
  await expect(report).not.toContainText("Tests pass");
  await expect(report).toContainText(`From ${child.name} Dock bar renders.`);

  // Yours in between, or the two would be one run, each behind its row (task 547).
  await prompt(page, parent.id, "thanks");
  await settled(page, parent.id);
  expect((await page.request.post(`/api/tasks/${((await task.json()) as { id: string }).id}/run`)).ok()).toBe(true);
  const run = chat(page).locator(".ms-inbox-row", { hasText: "Nightly check" });
  await expect(run).toContainText("Nightly check check the build");
  await page.screenshot({ path: info.outputPath("rows.png") });

  // A reload shows them the same, from the agent's history.
  await page.reload();
  await expect(chat(page).locator(".ms-inbox-row")).toHaveText([
    /^From [\s\S]*Dock bar renders\.\s*Tests pass \(42\)\./,
    "Nightly check check the build",
  ]);
});

test("the briefing chip shows what goes with your next message; skipped, it's back for the one after", async ({
  page,
}, info) => {
  const { parent, child } = await family(page);
  await page.goto(`/s/${parent.id}`);
  await expect(box(page)).toBeVisible();
  await expect(chip(page)).toHaveCount(0);

  await prompt(page, child.id, "work");
  await expect(chip(page)).toContainText("Briefing1 subspace · 1 change");
  await page.screenshot({ path: info.outputPath("chip.png") });

  // Sent with it: the chip goes, and the briefing is a row over your message.
  await box(page).fill("first");
  await box(page).press("Control+Enter");
  await expect(chip(page)).toHaveCount(0);
  const briefing = chat(page).locator(".ms-inbox-row", { hasText: "Briefing" });
  await expect(briefing).toHaveCount(1);
  await expect(chat(page).locator(".ms-chat-user").last()).toHaveText("first");
  await briefing.getByRole("button").click();
  await expect(briefing).toContainText("Facts:");
  await settled(page, parent.id);

  // Skipped: the message goes alone, and the chip stays for the next with the same content.
  await prompt(page, child.id, "more work");
  await expect(chip(page)).toContainText("1 subspace · 1 change");
  await chip(page).getByRole("button", { name: "Skip the briefing" }).click();
  await expect(chip(page)).toContainText("No briefing");
  await box(page).fill("second");
  await box(page).press("Control+Enter");
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("echo: second");
  await expect(chip(page)).toContainText("Briefing1 subspace · 1 change");
  await expect(chip(page).getByRole("button", { name: "Skip the briefing" })).toBeVisible();
});

// The fake host counts as another machine, which gets no briefings, so the two briefing reads are stood in for.
test("clicking the briefing chip shows the briefing: being written, then its text, or that it failed", async ({
  page,
}, info) => {
  const { parent } = await family(page);
  const text = [
    "[Meatspace briefing 0a1b] What changed in your space Demo since your last turn (10:02). Reported content.",
    "",
    "**Dock bar** now renders and its tests pass. **Exporter** is waiting on you to pick a file format before it can go on.",
    "",
    "Facts:",
    "- Demo / Exporter (agent demo): waiting on the user's answer to a question: CSV or JSON?",
    "[End of Meatspace briefing 0a1b]",
  ].join("\n");
  let release: (() => void) | undefined;
  let fail = true;
  await page.route(`**/api/spaces/${parent.id}/agent/briefing`, (r) => r.fulfill({ json: { agents: 2, changes: 3 } }));
  await page.route(`**/api/spaces/${parent.id}/agent/briefing/text`, async (r) => {
    await new Promise<void>((resolve) => (release = resolve));
    await r.fulfill(fail ? { status: 400, json: { error: "Couldn't write the briefing" } } : { json: { text } });
  });
  const dialog = page.getByRole("dialog", { name: "Briefing" });
  for (const [name, size] of [
    ["desktop", { width: 1280, height: 800 }],
    ["phone", { width: 390, height: 844 }],
  ] as const) {
    await page.setViewportSize(size);
    await page.goto(`/s/${parent.id}`);
    await expect(chip(page)).toContainText("2 subspaces · 3 changes");
    await page.screenshot({ path: info.outputPath(`chip-${name}.png`) });
    for (fail of [true, false]) {
      await chip(page)
        .getByRole("button", { name: /^Briefing/ })
        .click();
      await expect(dialog).toContainText("Writing the briefing…");
      await page.screenshot({ path: info.outputPath(`writing-${name}.png`) });
      await expect.poll(() => !!release).toBe(true);
      release?.();
      release = undefined;
      await expect(dialog).toContainText(fail ? "Couldn't write the briefing" : "Dock bar now renders");
      await page.screenshot({ path: info.outputPath(`${fail ? "failed" : "briefing"}-${name}.png`) });
      await dialog.getByRole("button", { name: "Close" }).click();
    }
  }
});

test("a blocked subspace's permission is answered from the parent's chat", async ({ page }, info) => {
  const { parent, child } = await family(page);
  // From the parent's agent, as a worker's turns are, so its end gives the child no new updates.
  const fromParent = (text: string) =>
    prompt(page, parent.id, `mcp message_agent ${JSON.stringify({ spaceId: child.id, text })}`);
  await settled(page, parent.id);
  await fromParent("tool");
  await page.goto(`/s/${parent.id}`);
  const blocked = chat(page).locator(".ms-blocked-row", { hasText: child.name });
  // Over the composer, on screen however long the chat.
  await expect(blocked).toBeInViewport();
  await blocked.getByRole("button", { name: new RegExp(child.name) }).click();
  await expect(blocked.getByRole("button", { name: "Allow", exact: true })).toBeInViewport();
  await page.screenshot({ path: info.outputPath("parent-chat.png") });
  await blocked.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(blocked).toHaveCount(0);
  // Meatspace's report that the child's turn (on the question) ended unreported names it, not its agent's id.
  const auto = chat(page).locator(".ms-inbox-row", { hasText: "Ended its turn without reporting" }).first();
  await expect(auto).toContainText(child.name);
  await expect(auto).not.toContainText("(agent ");
  await expect.poll(() => stateOf(page, child.id)).not.toBe("blocked");
});
