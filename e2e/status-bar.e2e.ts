import { expect, test } from "@playwright/test";

// The status bar (tasks 152, 153, 488): the plan's usage, each limit only when it applies, and a
// machine's load, which opens the task manager. The e2e server's usage is playwright.config.ts's FAKE_LIMITS.
const bar = (page: import("@playwright/test").Page) => page.locator(".ms-statusbar");

test("both limits and the load show; the task manager lists the programs, the server among them", async ({
  page,
}, info) => {
  await page.goto("/");
  await expect(bar(page).getByRole("button", { name: /^5-hour/ })).toBeVisible();
  await expect(bar(page)).toContainText("42%");
  await expect(bar(page).getByRole("button", { name: /^Weekly/ })).toContainText("7%");
  const load = bar(page).getByRole("button", { name: /^CPU \d+%/ });
  await page.screenshot({ path: info.outputPath("status-bar.png") });
  await expect(load).toBeVisible();
  await load.click();
  const dialog = page.getByRole("dialog", { name: "Task manager" });
  await expect(dialog.getByRole("cell", { name: "Meatspace", exact: true })).toBeVisible();
  await expect(dialog).toContainText(/of \d+ cores/);
  await page.screenshot({ path: info.outputPath("task-manager.png") });
  await dialog.getByRole("button", { name: "Close" }).click();
  await expect(dialog).toBeHidden();
});

test("a limit the plan doesn't have is hidden", async ({ page }) => {
  await page.route("/api/usage", (route) => route.fulfill({ json: { weekly: { percent: 12 } } }));
  await page.goto("/");
  await expect(bar(page).getByRole("button", { name: /^Weekly/ })).toContainText("12%");
  await expect(bar(page).getByRole("button", { name: /^5-hour/ })).toHaveCount(0);
});

// Task 174: the task manager says RAM is used, and sorts by CPU (at first) or memory.
test("the task manager sorts by CPU or memory, and its RAM reads as used of total", async ({ page }) => {
  const program = (name: string, cpu: number, memory: number) => ({
    id: name,
    name,
    kind: "other",
    processes: 1,
    cpu,
    memory,
  });
  await page.route("/api/system?programs", (route) =>
    route.fulfill({
      json: {
        cpu: 12,
        cores: 4,
        memory: { used: 3.3e9, total: 8.4e9 },
        programs: [program("busy", 40, 1e6), program("big", 1, 2e9), program("idle", 0, 5e6)],
      },
    }),
  );
  await page.goto("/");
  await bar(page)
    .getByRole("button", { name: /^CPU \d+%/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Task manager" });
  await expect(dialog).toContainText("RAM 3.1 GB used of 7.8 GB");
  const names = () => dialog.locator("tbody .ms-tcol-main").allInnerTexts();
  await expect.poll(names).toEqual(["busy", "big", "idle"]);
  await expect(dialog.getByRole("columnheader", { name: "CPU" })).toHaveAttribute("aria-sort", "descending");
  await dialog.getByRole("button", { name: "Memory" }).click();
  await expect.poll(names).toEqual(["big", "idle", "busy"]);
  await expect(dialog.getByRole("columnheader", { name: "Memory" })).toHaveAttribute("aria-sort", "descending");
  await expect(dialog.getByRole("columnheader", { name: "CPU" })).not.toHaveAttribute("aria-sort");
});

// Task 174: on the smallest phones the limits keep their names and nothing is cut off.
test("at 320px wide, both limits fit, named in full, with the load on a row of its own", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "a phone width");
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto("/");
  await expect(bar(page).getByRole("button", { name: /^5-hour/ })).toContainText("5-hour");
  await expect(bar(page).getByRole("button", { name: /^Weekly/ })).toContainText("Weekly");
  await expect(bar(page).getByRole("button", { name: /^CPU \d+%/ })).toBeVisible();
  const cut = await bar(page).evaluate((b) =>
    [b, ...b.querySelectorAll(".ms-statusbar-limit, .ms-statusbar-load")]
      .filter((e) => e.scrollWidth > e.clientWidth + 1)
      .map((e) => e.textContent),
  );
  expect(cut).toEqual([]);
});

// Task 177: on a phone, tapping either limit opens its details in full: the share used and the full reset date and time.
test.describe("the usage details", () => {
  test.use({ timezoneId: "America/Los_Angeles", locale: "en-US" });
  for (const width of [360, 412]) {
    test(`at ${width}px wide, tapping a limit shows both limits in full`, async ({ page }, info) => {
      test.skip(info.project.name !== "phone", "a phone width");
      await page.setViewportSize({ width, height: 800 });
      await page.goto("/");
      for (const limit of ["5-hour", "Weekly"]) {
        await bar(page)
          .getByRole("button", { name: new RegExp(`^${limit}`) })
          .click();
        const dialog = page.getByRole("dialog", { name: "Usage" });
        await expect(dialog).toContainText(/5-hour\s*42% used\s*Resets Tue, Jan 1, 2030, 7:20\sAM/);
        await expect(dialog).toContainText(/Weekly\s*7% used\s*Resets Sun, Jan 6, 2030, 1:00\sAM/);
        // Every line sits whole inside the dialog.
        const cut = await dialog.evaluate((d) => {
          const box = d.getBoundingClientRect();
          return [...d.querySelectorAll("dt, dd > span")]
            .filter((e) => {
              const r = e.getBoundingClientRect();
              return e.scrollWidth > e.clientWidth + 1 || r.left < box.left || r.right > box.right;
            })
            .map((e) => e.textContent);
        });
        expect(cut).toEqual([]);
        await page.screenshot({ path: info.outputPath(`usage-${width}-${limit}.png`) });
        await dialog.getByRole("button", { name: "Close" }).click();
        await expect(dialog).toBeHidden();
      }
      await page.screenshot({ path: info.outputPath(`bar-${width}.png`) });
    });
  }
});

// Task 177 QA: realistic usage (a reset in a couple of hours and one in days, the first at 80% and up),
// and a weekly-only plan, read in full at phone widths and on a laptop.
test.describe("the usage details, with realistic usage", () => {
  test.use({ timezoneId: "America/Los_Angeles", locale: "en-US" });
  // Tue, Jan 1, 2030, 5:00 AM in Los Angeles.
  const now = new Date("2030-01-01T13:00:00Z");
  const usage = {
    fiveHour: { percent: 86.4, resetsAt: "2030-01-01T15:20:00Z" },
    weekly: { percent: 61, resetsAt: "2030-01-04T09:00:00Z" },
  };
  const widths = { phone: [360, 412], laptop: [1440] } as Record<string, number[]>;
  for (const width of [360, 412, 1440]) {
    test(`at ${width}px wide, the bar names each limit and its details read in full`, async ({ page }, info) => {
      test.skip(!widths[info.project.name]?.includes(width), "another project's width");
      await page.clock.setFixedTime(now);
      await page.route("/api/usage", (route) => route.fulfill({ json: usage }));
      await page.setViewportSize({ width, height: width > 500 ? 900 : 800 });
      await page.goto("/");
      const fiveHour = bar(page).getByRole("button", { name: /^5-hour/ });
      // What's shown, not the hidden reset or time until.
      const shown = { useInnerText: true };
      // Its labels are upper case and its parts may sit on lines of their own, as innerText reads them.
      const as = (text: string) => new RegExp(`^${text.replace(/ /g, "\\s+")}$`, "i");
      await expect(fiveHour).toHaveText(as(width > 500 ? "5-hour 86% · 7:20 AM" : "5-hour 86% · 2h"), shown);
      await expect(fiveHour).toHaveAttribute("data-high");
      await expect(bar(page).getByRole("button", { name: /^Weekly/ })).toHaveText(
        as(width > 500 ? "Weekly 61% · Fri 1:00 AM" : "Weekly 61% · 3d"),
        shown,
      );
      await expect(bar(page).getByRole("button", { name: /^CPU \d+%/ })).toBeVisible();
      await page.screenshot({ path: info.outputPath(`bar-realistic-${width}.png`) });
      await fiveHour.click();
      const dialog = page.getByRole("dialog", { name: "Usage" });
      await expect(dialog).toContainText(/5-hour\s*86% used\s*Resets Tue, Jan 1, 7:20\sAM/);
      await expect(dialog).toContainText(/Weekly\s*61% used\s*Resets Fri, Jan 4, 1:00\sAM/);
      await expect(dialog.locator("dd[data-high]")).toHaveCount(1);
      await expect(dialog.locator("dd[data-high]")).toContainText("86% used");
      const cut = await dialog.evaluate((d) => {
        const box = d.getBoundingClientRect();
        return [...d.querySelectorAll("dt, dd > span, .ms-usage-resets > span")]
          .filter((e) => {
            const r = e.getBoundingClientRect();
            return e.scrollWidth > e.clientWidth + 1 || r.left < box.left || r.right > box.right;
          })
          .map((e) => e.textContent);
      });
      expect(cut).toEqual([]);
      await page.screenshot({ path: info.outputPath(`usage-realistic-${width}.png`) });
      // Escape closes it, and focus goes back to the limit that opened it.
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(fiveHour).toBeFocused();
      // The keyboard opens it too.
      await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible();
    });
  }

  test("a weekly-only plan's details show only the weekly limit", async ({ page }, info) => {
    test.skip(info.project.name !== "phone", "a phone width");
    await page.clock.setFixedTime(now);
    await page.route("/api/usage", (route) =>
      route.fulfill({ json: { weekly: { percent: 95, resetsAt: "2030-01-02T15:00:00Z" } } }),
    );
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await expect(bar(page).getByRole("button", { name: /^5-hour/ })).toHaveCount(0);
    await bar(page)
      .getByRole("button", { name: /^Weekly/ })
      .click();
    const dialog = page.getByRole("dialog", { name: "Usage" });
    await expect(dialog).toContainText(/Weekly\s*95% used\s*Resets Wed, Jan 2, 7:00\sAM/);
    await expect(dialog).not.toContainText("5-hour");
    await expect(dialog.locator("dd[data-high]")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("usage-weekly-only-360.png") });
  });
});

// Task 488: the drop-down picks whose CPU and RAM the bar and the task manager show.
test("the drop-down picks the machine, which stays after a reload; one without numbers says why", async ({ page }) => {
  const host = (name: string) => ({ name, roots: [], connected: true });
  await page.route("/api/hosts", (route) => route.fulfill({ json: [host("local"), host("workshop"), host("away")] }));
  const load = { cpu: 61, cores: 8, memory: { used: 2 ** 31, total: 2 ** 33 } };
  await page.route(/\/api\/system\?.*host=workshop/, (route) => route.fulfill({ json: { ...load, programs: [] } }));
  await page.route(/\/api\/system\?.*host=away/, (route) => route.fulfill({ json: { unavailable: "offline" } }));
  await page.goto("/");
  const pick = async (name: string) => {
    await bar(page)
      .getByRole("button", { name: /^Machine/ })
      .click();
    await page.getByRole("menuitemradio", { name }).click();
  };
  await pick("workshop");
  await expect(bar(page)).toContainText("CPU 61%");
  await page.reload();
  await expect(bar(page)).toContainText("CPU 61%");
  await bar(page)
    .getByRole("button", { name: /^CPU 61%/ })
    .click();
  const dialog = page.getByRole("dialog", { name: "Task manager: workshop" });
  await expect(dialog).toContainText("of 8 cores");
  await dialog.getByRole("button", { name: "Close" }).click();
  await pick("away");
  await expect(bar(page).getByRole("button", { name: "Offline" })).toBeVisible();
  await expect(bar(page)).not.toContainText("CPU");
});
