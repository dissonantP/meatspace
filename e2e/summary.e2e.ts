import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The server playwright.config.ts starts has the fake host and a fake summarizer (the summary is the log).
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the fake host and summarizer of the server playwright.config.ts starts",
);

const settings = { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } };
async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, settings, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
/** Prompts the space's agent and waits for the reply in its log. */
async function work(page: Page, id: string, text: string) {
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
  await expect
    .poll(async () => {
      const agent = await (await page.request.get(`/api/spaces/${id}/agent`)).json();
      return agent?.state;
    })
    .toBe("idle");
}

const summary = (page: Page) => page.getByRole("tabpanel", { name: "Summary" });
const tabs = (page: Page) => page.getByRole("tablist", { name: "Space" }).getByRole("tab");

test("a parent's Summary tab tells the work in its child since you last looked, then that nothing is new", async ({
  page,
}, info) => {
  const stamp = Date.now().toString(36);
  const parent = await newSpace(page, `Parent ${stamp}`);
  const child = await newSpace(page, `Child ${stamp}`, parent);
  await work(page, child, `fix the flaky test ${stamp}`);

  await page.goto(`/s/${parent}`);
  // Summary is last on wider screens, right after Chat on a phone.
  const phone = (page.viewportSize()?.width ?? 0) <= 700;
  await expect(tabs(page)).toHaveText(
    phone
      ? ["Chat", "Summary", "Tasks", "Files", "Site", "Terminals", "Workflows", "Subspaces"]
      : ["Chat", "Tasks", "Files", "Site", "Terminals", "Workflows", "Subspaces", "Summary"],
  );
  await tabs(page).filter({ hasText: "Summary" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${parent}/summary$`));

  const text = summary(page).locator(".ms-md");
  await expect(text).toContainText(`fix the flaky test ${stamp}`);
  // Never looked before: it covers everything so far, and says when it was written.
  await expect(summary(page).locator(".ms-summary-head")).toHaveText(/^Everything so far, written \d?\d:\d\d/);
  // No wider than the content measure (--content-w, in characters), and nothing scrolls sideways.
  const [width, ch] = await summary(page)
    .locator(".ms-summary")
    .evaluate((el) => {
      const measure = Number.parseFloat(getComputedStyle(el).getPropertyValue("--content-w"));
      const probe = el.appendChild(document.createElement("span"));
      probe.textContent = "0".repeat(measure);
      const w = probe.getBoundingClientRect().width;
      probe.remove();
      return [el.getBoundingClientRect().width, w];
    });
  expect(width).toBeLessThanOrEqual(ch + 1);
  expect(await summary(page).evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath("summary.png") });

  // Opening it moved the bookmark: looking again, nothing is new.
  await page.reload();
  await expect(summary(page).getByText(/^Nothing new since \d?\d:\d\d/)).toBeVisible();
  // Under it, the summary you saw.
  await expect(text).toContainText(`fix the flaky test ${stamp}`);
  await page.screenshot({ path: info.outputPath("nothing-new.png") });

  // New work shows only that.
  await work(page, child, `second job ${stamp}`);
  await page.reload();
  await expect(text).toContainText(`second job ${stamp}`);
  await expect(summary(page).locator(".ms-summary-head")).toHaveText(/^Since \d?\d:\d\d/);
  await expect(text).not.toContainText("flaky");
});
