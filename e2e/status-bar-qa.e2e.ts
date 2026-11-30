import { type ChildProcess, spawn } from "node:child_process";
import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST, FAKE_LIMITS } from "../playwright.config";

// QA flows for the status bar (152) and the task manager (153). The e2e server's usage is
// playwright.config.ts's FAKE_LIMITS; its agents are the scripted fake, so an agent's Claude process
// is stood in for by a process carrying the agent's `--session-id`, as Claude's does.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const bar = (page: Page) => page.locator(".ms-statusbar");
const loadButton = (page: Page) => bar(page).getByRole("button", { name: /CPU \d+%/ });
const stampOf = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
const SHOTS = process.env.QA_SHOTS ?? "test-results";

/** How the App shows a reset time that isn't today: weekday and time, in the browser's zone. */
const resetLabel = (iso: string, page: Page) =>
  page.evaluate((iso) => {
    const at = new Date(iso);
    return `${at.toLocaleDateString([], { weekday: "short" })} ${at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  }, iso);

test("both limits show their percent used and reset time, at every width", async ({ page }, info) => {
  test.skip(test.info().project.name === "phone", "a phone's status bar has no load or task manager");
  await page.goto("/");
  await expect(loadButton(page)).toBeVisible();
  await expect(bar(page)).toContainText("42%");
  await expect(bar(page)).toContainText("7%");
  // On a phone a reset shows as the time until it (· 4h, · 3d); wider, as its weekday and time.
  if ((page.viewportSize()?.width ?? 0) <= 480)
    for (const name of ["5-hour", "Weekly"])
      await expect(
        bar(page)
          .getByRole("button", { name: new RegExp(`^${name} `) })
          .getByText(/^· \d+[mhd]$/),
      ).toBeVisible();
  else {
    await expect(bar(page).getByText(await resetLabel(FAKE_LIMITS.five_hour.resets_at, page))).toBeVisible();
    await expect(bar(page).getByText(await resetLabel(FAKE_LIMITS.seven_day.resets_at, page))).toBeVisible();
  }
  // The load readouts: CPU and RAM, at every width (task 153).
  await expect(loadButton(page).getByText(/^CPU \d+%/)).toBeVisible();
  await expect(loadButton(page).getByText(/^RAM \d/)).toBeVisible();
  // Nothing in the bar is cut off or pushed out of view.
  expect(await bar(page).evaluate((e) => e.scrollWidth <= e.clientWidth)).toBe(true);
  await page.screenshot({ path: `${SHOTS}/qa-status-bar-${info.project.name}.png` });
});

test("at the longest everyday values, no limit, reset time or readout is cut off", async ({ page }) => {
  test.skip(test.info().project.name === "phone", "a phone's status bar has no load or task manager");
  const from = Date.now();
  await page.route("/api/usage", (route) =>
    route.fulfill({
      json: {
        fiveHour: { percent: 100, resetsAt: new Date(from + 50 * 60_000).toISOString() },
        weekly: { percent: 100, resetsAt: new Date(from + 6.4 * 86_400_000).toISOString() },
      },
    }),
  );
  await page.route("/api/system", (route) =>
    route.fulfill({ json: { cpu: 100, cores: 4, memory: { used: 7.9e9, total: 8.4e9 } } }),
  );
  await page.goto("/");
  await expect(loadButton(page)).toContainText("RAM");
  const cut = await bar(page).evaluate((b) =>
    [b, ...b.querySelectorAll(".ms-statusbar-limit, .ms-statusbar-load")]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.textContent),
  );
  expect(cut).toEqual([]);
});

test("with no usage (the CLI failed), the limits are hidden and the load still shows", async ({ page }) => {
  test.skip(test.info().project.name === "phone", "a phone's status bar has no load or task manager");
  await page.route("/api/usage", (route) => route.fulfill({ status: 502, json: { error: "not logged in" } }));
  await page.goto("/");
  await expect(loadButton(page)).toBeVisible();
  await expect(bar(page).locator(".ms-statusbar-limit")).toHaveCount(0);
});

test("a plan with only a 5-hour limit shows just that one", async ({ page }) => {
  await page.route("/api/usage", (route) => route.fulfill({ json: { fiveHour: { percent: 91 } } }));
  await page.goto("/");
  await expect(bar(page).locator(".ms-statusbar-limit")).toHaveCount(1);
  await expect(bar(page)).toContainText("91%");
});

let stand: ChildProcess | undefined;
test.afterEach(() => {
  stand?.kill();
  stand = undefined;
});

test("the task manager lists an agent's process under its space, with its CPU and memory, refreshed live", async ({
  page,
}, info) => {
  // Behaviour, not layout: one width, so four busy processes don't starve the machine's browsers.
  test.skip(info.project.name !== "laptop", "runs at one width");
  const name = `Busy ${stampOf()}`;
  const created = await page.request.post("/api/spaces", {
    data: { name, settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } } },
  });
  const { id } = (await created.json()) as { id: string };
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "hello" } })).ok()).toBe(true);
  const sessionOf = async () => {
    const all = (await (await page.request.get("/api/agents/sessions")).json()) as { id: string; spaceId?: string }[];
    return all.find((s) => s.spaceId === id)?.id;
  };
  await expect.poll(sessionOf).toBeTruthy();
  const session = (await sessionOf()) as string;
  // Its Claude process: busy, and holding some memory.
  stand = spawn(
    process.execPath,
    [
      "-e",
      // Busy half the time: plain CPU use, without hogging a core.
      "const keep = Buffer.alloc(64 * 1024 * 1024, 1); setInterval(() => { const end = Date.now() + 50; while (Date.now() < end) keep[0]++; }, 100);",
      "--",
      "--session-id",
      session,
    ],
    { stdio: "ignore" },
  );

  await page.goto("/");
  await loadButton(page).click();
  const dialog = page.getByRole("dialog", { name: "Task manager" });
  const row = dialog.getByRole("row").filter({ hasText: name });
  await expect(row).toHaveCount(1);
  await expect(row.getByRole("img", { name: "Agent" })).toBeVisible();
  // Plausible: a busy loop shows CPU, and at least the 64 MB it holds.
  await expect
    .poll(
      async () => {
        const cells = await row.getByRole("cell").allInnerTexts();
        const cpu = Number(cells.find((c) => c.endsWith("%"))?.replace("%", ""));
        const mem = cells.find((c) => / (MB|GB)$/.test(c)) ?? "";
        return cpu > 0 && (mem.endsWith("GB") || Number.parseFloat(mem) >= 64);
      },
      { timeout: 15_000 },
    )
    .toBe(true);
  // Refreshed live: it keeps asking for the programs while open.
  let reads = 0;
  page.on("request", (r) => r.url().includes("/api/system?programs") && reads++);
  await expect.poll(() => reads, { timeout: 10_000 }).toBeGreaterThanOrEqual(2);
  await expect(dialog.getByRole("cell", { name: "Meatspace", exact: true })).toBeVisible();
  await page.screenshot({ path: `${SHOTS}/qa-task-manager-${info.project.name}.png` });

  // Once the process ends, its row goes.
  stand.kill();
  await expect(row).toHaveCount(0, { timeout: 10_000 });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});
