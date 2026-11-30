import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for task 104 (permission card). Needs the fake agent host of the server playwright.config.ts starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const card = (page: Page) => chat(page).getByRole("region", { name: /^Permission/ });
const rows = (page: Page) => chat(page).locator(".ms-tool");

async function newSpace(request: APIRequestContext) {
  const created = await request.post("/api/spaces", {
    data: {
      name: `PermQA ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  const state = async () => ((await (await request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
  const prompt = async (text: string) =>
    expect((await request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
  return { id, state, prompt };
}

test("ask-first edit flow: card shows the edit, Allow / Deny / Always allow collapse into marked rows", async ({
  page,
}, info) => {
  const { id, state, prompt } = await newSpace(page.request);
  await page.goto(`/s/${id}`);
  await prompt("edit a.txt");

  // The card: what's being approved, its diff, three buttons, Allow the only filled one.
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText("a.txt");
  await expect(card(page).locator(".ms-tool-diff")).toBeVisible();
  const buttons = card(page).locator("button");
  await expect(buttons).toHaveText(["Allow", "Always allow", "Deny"]);

  // Left rule, not a full border.
  const box = await card(page).evaluate((el) => {
    const s = getComputedStyle(el);
    return {
      borders: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth],
      shadow: s.boxShadow,
      outline: s.outlineStyle,
    };
  });
  const leftRule = box.shadow.includes("inset") || box.borders[3] !== "0px";
  expect(leftRule, `card has a left rule: ${JSON.stringify(box)}`).toBe(true);
  expect(box.borders.slice(0, 3), "no top/right/bottom border").toEqual(["0px", "0px", "0px"]);
  if (box.shadow !== "none") {
    // Only one inset shadow, offset to the left side (positive x, zero y, no blur/spread).
    expect(box.shadow).toMatch(/^rgba?\([^)]*\) [1-9]\d*(\.\d+)?px 0px 0px 0px inset$/);
  }
  expect(box.outline).toBe("none");

  // Allow is the only filled button: compare backgrounds.
  const backgrounds = await buttons.evaluateAll((bs) => bs.map((b) => getComputedStyle(b).backgroundColor));
  const transparent = (c: string) => c === "rgba(0, 0, 0, 0)" || c === "transparent";
  expect(transparent(backgrounds[0] ?? ""), `Allow is filled: ${backgrounds}`).toBe(false);
  const cardBg = await card(page).evaluate((el) => getComputedStyle(el).backgroundColor);
  for (const bg of backgrounds.slice(1))
    expect(bg === backgrounds[0], `others differ from Allow: ${backgrounds}`).toBe(false);
  info.annotations.push({ type: "backgrounds", description: `${backgrounds.join(" | ")} card ${cardBg}` });

  // The space is blocked while the card is open, in the API and in the UI.
  await expect.poll(state).toBe("blocked");
  await expect(page.locator('.ms-st[data-state="blocked"]').first()).toBeAttached();
  await page.screenshot({ path: info.outputPath("card.png"), fullPage: true });

  // Allow: it runs, the card collapses into a row marked allowed.
  await card(page).getByRole("button", { name: "Allow", exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).nth(0)).toContainText("a.txt");
  await expect(rows(page).nth(0)).toContainText("allowed");
  await expect(rows(page).nth(0)).not.toContainText("always");
  await expect(chat(page).getByText("edited a.txt")).toBeVisible();
  await expect.poll(state).not.toBe("blocked");

  // Deny: the row is marked denied and the edit didn't happen.
  await prompt("edit b.txt");
  await expect(card(page)).toBeVisible();
  await expect.poll(state).toBe("blocked");
  await card(page).getByRole("button", { name: "Deny" }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(rows(page).nth(1)).toContainText("denied");
  await expect(chat(page).getByText("didn't edit b.txt")).toBeVisible();
  await expect.poll(state).not.toBe("blocked");

  // Always allow: marked always allowed; later edits in the session run without asking.
  await prompt("edit c.txt");
  await card(page).getByRole("button", { name: "Always allow" }).click();
  await expect(rows(page).nth(2)).toContainText("always allowed");
  await expect(chat(page).getByText("edited c.txt")).toBeVisible();
  await prompt("edit d.txt");
  await expect(chat(page).getByText("edited d.txt")).toBeVisible();
  await prompt("edit e.txt");
  await expect(chat(page).getByText("edited e.txt")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect(rows(page)).toHaveCount(5);
  await page.screenshot({ path: info.outputPath("answered.png"), fullPage: true });

  // Reload keeps rows and marks.
  await page.reload();
  await expect(rows(page)).toHaveCount(5);
  await expect(rows(page).nth(0)).toContainText("allowed");
  await expect(rows(page).nth(1)).toContainText("denied");
  await expect(rows(page).nth(2)).toContainText("always allowed");
  await expect(card(page)).toHaveCount(0);
});

test("an open card survives a reload and can still be answered, by keyboard", async ({ page }) => {
  const { id, state, prompt } = await newSpace(page.request);
  await prompt("edit k.txt");
  await expect.poll(state).toBe("blocked");
  await page.goto(`/s/${id}`);
  await expect(card(page)).toBeVisible();
  await page.reload();
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText("k.txt");
  const allow = card(page).getByRole("button", { name: "Allow", exact: true });
  await allow.focus();
  await expect(allow).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(card(page)).toHaveCount(0);
  await expect(rows(page).nth(0)).toContainText("allowed");
  await expect.poll(state).not.toBe("blocked");
});

test("a request never answered (turn cancelled) collapses into a row marked cancelled", async ({ page }) => {
  const { id, state, prompt } = await newSpace(page.request);
  await page.goto(`/s/${id}`);
  await prompt("edit x.txt");
  await expect(card(page)).toBeVisible();
  expect((await page.request.post(`/api/spaces/${id}/agent/cancel`)).ok()).toBe(true);
  await expect(card(page)).toHaveCount(0);
  await expect(rows(page).nth(0)).toContainText("cancelled");
  await expect.poll(state).not.toBe("blocked");
  await page.reload();
  await expect(rows(page).nth(0)).toContainText("cancelled");
});

test("a two-option request shows Allow and Deny only", async ({ page }) => {
  const { id, prompt } = await newSpace(page.request);
  await page.goto(`/s/${id}`);
  await prompt("tool");
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator("button")).toHaveText(["Allow", "Deny"]);
  await card(page).getByRole("button", { name: "Deny" }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(rows(page).nth(0)).toContainText("denied");
});

test("the answer API rejects bad input and a second answer", async ({ page }) => {
  const { id, state, prompt } = await newSpace(page.request);
  await page.goto(`/s/${id}`);
  await prompt("edit z.txt");
  await expect(card(page)).toBeVisible();
  const base = `/api/spaces/${id}/agent/permissions`;
  const unknown = await page.request.post(`${base}/nope`, { data: { optionId: "allow" } });
  expect(unknown.status(), await unknown.text()).toBeGreaterThanOrEqual(400);
  expect(unknown.status()).toBeLessThan(500);
  const empty = await page.request.post(`${base}/nope`, { data: {} });
  expect(empty.status()).toBe(400);

  // Find the real request id from the events stream is awkward; instead answer with a bad option via the UI's id.
  // A bad option on the real request: intercept the UI's call to learn the request id.
  const [req] = await Promise.all([
    page.waitForRequest((r) => r.url().includes("/agent/permissions/") && r.method() === "POST"),
    card(page).getByRole("button", { name: "Allow", exact: true }).click(),
  ]);
  await expect(card(page)).toHaveCount(0);
  const again = await page.request.post(req.url(), { data: { optionId: "allow" } });
  expect(again.status(), "second answer is refused").toBeGreaterThanOrEqual(400);
  expect(again.status()).toBeLessThan(500);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).nth(0)).toContainText("allowed");
  await expect.poll(state).not.toBe("blocked");

  // Bad option id on a fresh request.
  const [req2] = await Promise.all([
    page.waitForRequest((r) => r.url().includes("/agent/permissions/") && r.method() === "POST"),
    (async () => {
      await prompt("edit y.txt");
      await expect(card(page)).toBeVisible();
      await page.route("**/agent/permissions/**", (route) => route.fulfill({ status: 500, body: "boom" }));
      await card(page).getByRole("button", { name: "Deny" }).click();
    })(),
  ]);
  // A failed answer shows an error and leaves the card answerable.
  await expect(card(page)).toBeVisible();
  await expect(card(page).locator(".ms-state")).toBeVisible();
  await expect(card(page).getByRole("button", { name: "Deny" })).toBeEnabled();
  await page.unroute("**/agent/permissions/**");
  const bad = await page.request.post(req2.url(), { data: { optionId: "not-an-option" } });
  expect(bad.status(), await bad.text()).toBeGreaterThanOrEqual(400);
  expect(bad.status()).toBeLessThan(500);
  await expect(card(page)).toBeVisible();
  await card(page).getByRole("button", { name: "Deny" }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(rows(page).nth(1)).toContainText("denied");
});

test("an answer from another tab collapses the card here too", async ({ page, context }) => {
  const { id, prompt } = await newSpace(page.request);
  await page.goto(`/s/${id}`);
  const other = await context.newPage();
  await other.goto(`/s/${id}`);
  await expect(chat(other)).toBeVisible();
  await prompt("edit t.txt");
  await expect(card(page)).toBeVisible();
  await expect(card(other)).toBeVisible();
  await card(other).getByRole("button", { name: "Always allow" }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(rows(page).nth(0)).toContainText("always allowed");
  await other.close();
});
