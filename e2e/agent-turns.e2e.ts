import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// A turn another agent's message starts shows as working while it runs, and as done after (task 248). Such turns give no new updates (06_FLOW_DECISIONS).
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });

async function space(page: Page, name: string) {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `${name} ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  return (await created.json()) as { id: string; name: string };
}
const prompt = (page: Page, id: string, text: string) =>
  page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } });
const read = async (page: Page, id: string) =>
  (await (await page.request.get(`/api/spaces/${id}`)).json()) as {
    state: string;
    newUpdates: boolean;
    agentId: string;
  };

test("an agent's message to a sleeping agent shows it working, then idle again", async ({ page }, info) => {
  const from = await space(page, "Sender");
  const to = await space(page, "Receiver");
  for (const s of [from, to]) expect((await prompt(page, s.id, "hi")).ok()).toBe(true);
  await expect.poll(async () => (await read(page, to.id)).state).toBe("idle");
  await expect.poll(async () => (await read(page, from.id)).state).toBe("idle");
  const { agentId } = await read(page, to.id);
  expect((await page.request.post(`/api/agents/sessions/${agentId}/sleep`)).ok()).toBe(true);
  expect((await page.request.post(`/api/spaces/${to.id}/seen`)).ok()).toBe(true);

  await page.goto(`/s/${to.id}`);
  const message = { spaceId: to.id, text: "wait" };
  expect((await prompt(page, from.id, `mcp message_agent ${JSON.stringify(message)}`)).ok()).toBe(true);
  await expect.poll(async () => (await read(page, to.id)).state).toBe("working");
  await expect(
    chat(page)
      .getByRole("status")
      .filter({ hasText: /Waking…|Working…/ }),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("working.png") });

  expect((await page.request.post(`/api/spaces/${to.id}/agent/cancel`)).ok()).toBe(true);
  await expect(chat(page).getByRole("status")).toHaveCount(0);
  await expect.poll(async () => (await read(page, to.id)).state).toBe("idle");
  expect((await read(page, to.id)).newUpdates).toBe(false);
});
