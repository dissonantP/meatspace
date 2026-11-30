import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

async function space(page: Page, name: string) {
  const created = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  expect(created.ok()).toBe(true);
  return ((await created.json()) as { id: string }).id;
}

test("a /s/<id> link in an agent's message opens that space without a reload; a missing space fails gracefully", async ({
  page,
}, info) => {
  const tag = Date.now().toString(36);
  const [a, b] = [await space(page, `Links A ${tag}`), await space(page, `Links B ${tag}`)];
  await page.request.post(`/api/spaces/${a}/agent/prompt`, {
    data: { text: `see [space B](/s/${b}) or [gone](/s/nope-${tag})` },
  });
  await page.goto(`/s/${a}`);
  const agent = page.getByRole("tabpanel", { name: "Chat" }).locator(".ms-chat-agent");
  await expect(agent.getByRole("link", { name: "space B" })).toHaveAttribute("href", `/s/${b}`);
  await page.screenshot({ path: info.outputPath("link.png") });

  await page.evaluate(() => {
    (window as unknown as { kept: boolean }).kept = true;
  });
  await agent.getByRole("link", { name: "space B" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${b}$`));
  await expect(page.getByRole("heading", { name: `Links B ${tag}` })).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true);

  await page.goBack();
  await agent.getByRole("link", { name: "gone" }).click();
  await expect(page.getByText("This space doesn’t exist")).toBeVisible();
  await page.screenshot({ path: info.outputPath("missing.png") });
});
