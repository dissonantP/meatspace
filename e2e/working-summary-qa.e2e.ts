import { tmpdir } from "node:os";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { crashHost, FAKE_FOLDER, FAKE_HOST, hostUp } from "../playwright.config";

// QA flows for tasks 184 (the chat's working row) and 187 (Summary keeps the last summary while a
// new one is written). Needs the fake host and fake summarizer of the server playwright.config.ts starts.
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the fake host and summarizer of the server playwright.config.ts starts",
);

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const box = (page: Page) => chat(page).getByRole("textbox", { name: "Message" });
const working = (page: Page) => chat(page).getByRole("status").filter({ hasText: "Working…" });
const summaryPanel = (page: Page) => page.getByRole("tabpanel", { name: "Summary" });

async function newSpace(request: APIRequestContext, name: string, host: string = FAKE_HOST) {
  const created = await request.post("/api/spaces", {
    data: {
      name: `${name} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      settings: { host, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  return ((await created.json()) as { id: string }).id;
}
const agentState = async (request: APIRequestContext, id: string) =>
  ((await (await request.get(`/api/spaces/${id}/agent`)).json()) as { state?: string } | null)?.state;
async function send(page: Page, text: string) {
  await box(page).fill(text);
  await box(page).press("Control+Enter");
}
/** The working row is the last thing in the log's column. */
async function expectWorkingLast(page: Page) {
  await expect(working(page)).toBeVisible();
  const last = await chat(page)
    .locator(".ms-chat-column")
    .evaluate((c) => c.lastElementChild?.textContent ?? "");
  expect(last).toContain("Working…");
}

test.describe("184: working row", () => {
  test("shows from sending through a long turn and a reload, and goes when the turn is stopped", async ({
    page,
  }, info) => {
    const id = await newSpace(page.request, "Working QA");
    await page.goto(`/s/${id}`);
    await send(page, "wait");
    await expectWorkingLast(page);
    await expect.poll(() => agentState(page.request, id)).toBe("running");
    await page.screenshot({ path: info.outputPath("working.png") });
    await page.reload();
    await expectWorkingLast(page);
    await chat(page).getByRole("button", { name: "Stop" }).click();
    await expect.poll(() => agentState(page.request, id)).toBe("idle");
    await expect(working(page)).toHaveCount(0);
  });

  test("goes away when a quick turn ends, every time, including the first message that starts the agent", async ({
    page,
  }) => {
    const id = await newSpace(page.request, "Working quick QA");
    await page.goto(`/s/${id}`);
    for (let i = 0; i < 6; i++) {
      await send(page, `hello ${i}`);
      await expect(chat(page).locator(".ms-chat-agent").last()).toContainText(`hello ${i}`);
      await expect(working(page)).toHaveCount(0);
    }
  });

  test("tool calls: the row stays through them and goes when the turn ends", async ({ page }) => {
    const id = await newSpace(page.request, "Working tools QA");
    await page.goto(`/s/${id}`);
    await send(page, "read and run");
    await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("done");
    await expect(working(page)).toHaveCount(0);
  });

  test("hidden while the agent waits on you for permission, back once allowed, gone at the end", async ({ page }) => {
    const id = await newSpace(page.request, "Working perm QA");
    await page.goto(`/s/${id}`);
    await send(page, "tool");
    const allow = chat(page).getByRole("button", { name: "Allow", exact: true });
    await expect(allow).toBeVisible();
    await expect(working(page)).toHaveCount(0);
    await allow.click();
    await expect(chat(page)).toContainText("permission: allow");
    await expect(working(page)).toHaveCount(0);
  });

  test("hidden once the agent crashes", async ({ page }, info) => {
    // Its own project's host, since crashing ends the host's agent process for every space on it.
    const id = await newSpace(page.request, "Working crash QA", crashHost(info.project.name));
    await page.goto(`/s/${id}`);
    await send(page, "hi");
    await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("hi");
    await send(page, "crash");
    await expect.poll(async () => (await (await page.request.get(`/api/spaces/${id}`)).json()).state).toBe("crashed");
    await expect(working(page)).toHaveCount(0);
  });

  test("goes away when sending fails", async ({ page }) => {
    const id = await newSpace(page.request, "Working fail QA");
    await page.goto(`/s/${id}`);
    await page.route("**/agent/prompt", (r) =>
      r.fulfill({ status: 500, contentType: "application/json", body: '{"error":"boom"}' }),
    );
    await send(page, "never arrives");
    await expect(chat(page)).toContainText("boom");
    await expect(working(page)).toHaveCount(0);
  });

  test("not shown while the message waits for an offline host", async ({ page }, info) => {
    const host = `qa184-${info.project.name}-${Date.now().toString(36)}`;
    const hosts: { name: string; command: string[] }[] = await (await page.request.get("/api/hosts")).json();
    const fakeAgent = hosts.find((h) => h.name === FAKE_HOST)?.command.at(-1);
    expect(
      (
        await page.request.put(`/api/hosts/${host}`, {
          data: { command: ["sh", "-c", `test -e ${hostUp(host)} || exit 255; ${fakeAgent}`], roots: [tmpdir()] },
        })
      ).ok(),
    ).toBe(true);
    const id = await newSpace(page.request, "Working offline QA", host);
    await expect
      .poll(async () => (await (await page.request.get(`/api/spaces/${id}`)).json()).offlineHost, { timeout: 30_000 })
      .toBe(host);
    await page.goto(`/s/${id}`);
    await send(page, "waiting for the host");
    await page.waitForTimeout(1500);
    await expect(working(page)).toHaveCount(0);
  });
});

test.describe("187: summary while updating", () => {
  async function work(request: APIRequestContext, id: string, text: string) {
    expect((await request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
    await expect.poll(() => agentState(request, id)).toBe("idle");
  }
  const newSummary = (url: URL) => url.pathname.startsWith("/api/") && url.pathname.endsWith("/summary") && !url.search;
  /** Holds the waited summary read (the new summary) until `release` is called. */
  async function holdNewSummary(page: Page) {
    let release = () => {};
    const released = new Promise<void>((r) => {
      release = r;
    });
    await page.route(newSummary, async (route) => {
      await released;
      await route.continue();
    });
    return () => release();
  }

  test("the API answers updating with the last summary, without waiting", async ({ page }) => {
    const id = await newSpace(page.request, "Summary API QA");
    await work(page.request, id, "first job");
    const first = await (await page.request.get(`/api/spaces/${id}/summary`)).json();
    expect(first.summary.text).toContain("first job");
    await page.request.post(`/api/spaces/${id}/summary/seen`, { data: { cursor: first.cursor } });
    await work(page.request, id, "second job");
    const quick = await (await page.request.get(`/api/spaces/${id}/summary?wait=false`)).json();
    expect(quick.updating).toBe(true);
    expect(quick.last.text).toContain("first job");
    expect(quick.summary).toBeUndefined();
    const next = await (await page.request.get(`/api/spaces/${id}/summary`)).json();
    expect(next.summary.text).toContain("second job");
    expect(next.updating).toBeUndefined();
  });

  test("opening Summary shows the last one with an updating mark, then swaps in the new one; a reload keeps it", async ({
    page,
  }, info) => {
    const id = await newSpace(page.request, "Summary UI QA");
    await work(page.request, id, "first job");
    // First look ever: a loading state, then the summary.
    const releaseFirst = await holdNewSummary(page);
    await page.goto(`/s/${id}/summary`);
    await expect(summaryPanel(page).getByText("Writing the summary…")).toBeVisible();
    await expect(summaryPanel(page).locator(".ms-summary")).toHaveCount(0);
    releaseFirst();
    await expect(summaryPanel(page).locator(".ms-md")).toContainText("first job");
    await expect(summaryPanel(page).getByText("updating")).toHaveCount(0);
    await page.unroute(newSummary);

    await work(page.request, id, "second job");
    const release = await holdNewSummary(page);
    await page.reload();
    const head = summaryPanel(page).locator(".ms-summary-head");
    await expect(summaryPanel(page).locator(".ms-md")).toContainText("first job");
    await expect(head.getByText("updating")).toBeVisible();
    await expect(summaryPanel(page).getByText("Writing the summary…")).toHaveCount(0);
    await page.screenshot({ path: info.outputPath("updating.png") });
    release();
    await expect(summaryPanel(page).locator(".ms-md")).toContainText("second job");
    await expect(summaryPanel(page).locator(".ms-md")).not.toContainText(": first job");
    await expect(head.getByText("updating")).toHaveCount(0);
    await page.unroute(newSummary);

    // Seen: a reload has nothing new, under the summary just shown, with no updating mark.
    await page.reload();
    await expect(summaryPanel(page).getByText(/^Nothing new since/)).toBeVisible();
    await expect(summaryPanel(page).locator(".ms-md")).toContainText("second job");
    await expect(summaryPanel(page).getByText("updating")).toHaveCount(0);
  });

  test("the default summary prompt sizes the summary to what happened", async ({ page }) => {
    const prompts: { id: string; text: string; edited?: boolean }[] = await (
      await page.request.get("/api/reporting/prompts")
    ).json();
    const summary = prompts.find((p) => p.id === "summary");
    expect(summary?.text).not.toContain("Keep it short");
    expect(summary?.text).toContain("Size it to how much happened");
  });
});
