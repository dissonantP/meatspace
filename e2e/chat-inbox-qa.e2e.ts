import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA's extra flows for tasks 110-112: reports and task rows at the edges, skipping a briefing on a
// queued message, slash commands, and answering blocked spaces however their turn started.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const chip = (page: Page) => chat(page).locator(".ms-briefing-chip");
const rows = (page: Page) => chat(page).locator(".ms-inbox-row");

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
const prompt = async (page: Page, id: string, text: string, extra = {}) =>
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text, ...extra } })).ok()).toBe(true);
const stateOf = async (page: Page, id: string) =>
  ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
const settled = (page: Page, id: string) => expect.poll(() => stateOf(page, id)).toBe("idle");
const pending = async (page: Page, id: string) => (await page.request.get(`/api/spaces/${id}/agent/briefing`)).json();
const report = (text: string) => `mcp report ${JSON.stringify({ text })}`;

async function family(page: Page) {
  const parent = await newSpace(page, "Parent");
  // The fake host counts as another machine, so the parent gets briefings only with full access.
  expect((await page.request.put(`/api/space-levels/${parent.id}`, { data: { level: "full" } })).ok()).toBe(true);
  const child = await newSpace(page, "Child", parent.id);
  await prompt(page, child.id, "hi");
  await settled(page, child.id);
  await prompt(page, parent.id, "hi");
  await settled(page, parent.id);
  return { parent, child };
}

test("reports: a grandchild's goes to its own parent, one sent while the parent works waits and then shows; a task's row outlives the task", async ({
  page,
}) => {
  const { parent, child } = await family(page);
  const grand = await newSpace(page, "Grand", child.id);
  await prompt(page, grand.id, report("Grandchild done."));
  await settled(page, grand.id);
  await settled(page, child.id);

  await prompt(page, parent.id, "wait");
  await expect.poll(() => stateOf(page, parent.id)).toBe("working");
  await prompt(page, child.id, report("Sent while busy."));
  await settled(page, child.id);
  expect((await page.request.post(`/api/spaces/${parent.id}/agent/cancel`)).ok()).toBe(true);
  await settled(page, parent.id);

  // Yours in between, or the two would be one run, each behind its row (task 547).
  await prompt(page, parent.id, "thanks");
  await settled(page, parent.id);

  const task = await page.request.post("/api/tasks", {
    data: { name: "Gone task", spaceId: parent.id, schedule: "0 3 * * *", action: { kind: "prompt", text: "run it" } },
  });
  const taskId = ((await task.json()) as { id: string }).id;
  expect((await page.request.post(`/api/tasks/${taskId}/run`)).ok()).toBe(true);
  await expect.poll(() => pending(page, parent.id)).toBeNull();
  await settled(page, parent.id);
  expect((await page.request.delete(`/api/tasks/${taskId}`)).ok()).toBe(true);

  await page.goto(`/s/${parent.id}`);
  await expect(rows(page).filter({ hasText: "Sent while busy." })).toContainText(child.name);
  await expect(rows(page).filter({ hasText: "Gone task" })).toContainText("Gone task run it");
  // Only the briefing, which covers the grandchild's turn, mentions it: no report row.
  await expect(rows(page).filter({ hasText: "Grandchild done." }).filter({ hasNotText: "Briefing" })).toHaveCount(0);

  await page.goto(`/s/${child.id}`);
  await expect(rows(page).filter({ hasText: "Grandchild done." })).toContainText(grand.name);
});

test("a skipped briefing on a queued message keeps the bookmark; slash commands take no briefing and hide the chip", async ({
  page,
}) => {
  const { parent, child } = await family(page);
  await page.goto(`/s/${parent.id}`);
  await expect(box(page)).toBeVisible();

  await prompt(page, parent.id, "wait");
  await expect.poll(() => stateOf(page, parent.id)).toBe("working");
  await prompt(page, child.id, "work");
  await settled(page, child.id);
  await expect(chip(page)).toContainText("1 subspace · 1 change");

  await box(page).fill("/review");
  await expect(chip(page)).toHaveCount(0);
  await box(page).fill("/nosuchcommand");
  await expect(chip(page)).toHaveCount(1);

  await chip(page).getByRole("button", { name: "Skip the briefing" }).click();
  await box(page).fill("queued skipped");
  await box(page).press("Control+Enter");
  expect((await page.request.post(`/api/spaces/${parent.id}/agent/cancel`)).ok()).toBe(true);
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("echo: queued skipped");
  await settled(page, parent.id);
  expect(await pending(page, parent.id)).toEqual({ agents: 1, changes: 1 });

  // A slash command sent by the API leaves it too.
  await prompt(page, parent.id, "/review");
  await settled(page, parent.id);
  expect(await pending(page, parent.id)).toEqual({ agents: 1, changes: 1 });
  await expect(chip(page)).toContainText("Briefing1 subspace · 1 change");

  // Bad input is refused.
  const bad = await page.request.post(`/api/spaces/${parent.id}/agent/prompt`, {
    data: { text: "x", skipBriefing: "yes" },
  });
  expect(bad.status()).toBe(400);
});

test("blocked spaces: a permission denied in the space's own chat, two children in the parent's chat, a grandchild only in its own parent's", async ({
  page,
}) => {
  const { parent, child } = await family(page);
  const other = await newSpace(page, "Other", parent.id);
  const grand = await newSpace(page, "Grand", child.id);
  for (const s of [other, grand]) {
    await prompt(page, s.id, "hi");
    await settled(page, s.id);
  }
  for (const s of [child, other, grand]) expect((await page.request.post(`/api/spaces/${s.id}/seen`)).ok()).toBe(true);
  const fromParent = async (to: string, text: string) => {
    await settled(page, parent.id);
    await prompt(page, parent.id, `mcp message_agent ${JSON.stringify({ spaceId: to, text })}`);
  };

  await fromParent(child.id, "tool");
  await expect.poll(() => stateOf(page, child.id)).toBe("blocked");
  await page.goto(`/s/${child.id}`);
  await chat(page).getByRole("button", { name: "Deny", exact: true }).click();
  await settled(page, child.id);
  await expect(chat(page).locator(".ms-chat-agent").last()).toHaveText("permission: reject");

  await fromParent(child.id, "tool");
  await fromParent(other.id, "tool");
  await prompt(page, grand.id, "tool");
  for (const s of [child, other, grand]) await expect.poll(() => stateOf(page, s.id)).toBe("blocked");
  await page.goto(`/s/${parent.id}`);
  const blocked = chat(page).locator(".ms-blocked-row");
  await expect(blocked).toHaveCount(2);
  await expect(blocked.filter({ hasText: grand.name })).toHaveCount(0);
  for (const s of [child, other]) {
    const row = blocked.filter({ hasText: s.name });
    await row.getByRole("button", { name: new RegExp(s.name) }).click();
    await row.getByRole("button", { name: "Allow", exact: true }).click();
    await expect(row).toHaveCount(0);
  }
  await page.goto(`/s/${child.id}`);
  await expect(chat(page).locator(".ms-blocked-row", { hasText: grand.name })).toHaveCount(1);
});

test("a space blocked on your own prompt shows under the What's new filter, and stops being blocked once answered in its chat", async ({
  page,
}) => {
  const { child } = await family(page);
  expect((await page.request.post(`/api/spaces/${child.id}/seen`)).ok()).toBe(true);
  await prompt(page, child.id, "tool");
  await expect.poll(() => stateOf(page, child.id)).toBe("blocked");
  await page.goto("/?mode=folders");
  const navigator = page.getByRole("complementary", { name: "Navigator" });
  await navigator
    .getByRole("group", { name: "Filter spaces" })
    .getByRole("button", { name: /^What's new/ })
    .click();
  const listed = navigator.locator(".ms-row", { has: page.getByRole("button", { name: child.name, exact: true }) });
  await expect(listed).toBeVisible();
  await listed.getByRole("button", { name: child.name, exact: true }).click();
  await chat(page).getByRole("button", { name: "Allow", exact: true }).click();
  await expect.poll(() => stateOf(page, child.id)).not.toBe("blocked");
});
