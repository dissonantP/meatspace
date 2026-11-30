import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Space descriptions (task 165): written with the Summary, shown above it, and overridden in settings.
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the fake host and summarizer of the server playwright.config.ts starts",
);

const settings = { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } };

async function newSpace(page: Page, name: string) {
  const res = await page.request.post("/api/spaces", { data: { name, settings } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

const summary = (page: Page) => page.getByRole("tabpanel", { name: "Summary" });
const description = (page: Page) => summary(page).getByRole("region", { name: "What it's for" }).locator("p");

test("after some work the description shows above the summary; one set in settings replaces it until cleared", async ({
  page,
}, info) => {
  const name = `Registry ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const id = await newSpace(page, name);
  expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: "plan the docs" } })).ok()).toBe(
    true,
  );
  await expect.poll(async () => (await (await page.request.get(`/api/spaces/${id}/agent`)).json())?.state).toBe("idle");

  // Written in the background once a summary is.
  await expect
    .poll(async () => (await (await page.request.get(`/api/spaces/${id}/summary`)).json()).description)
    .toBeTruthy();
  await page.goto(`/s/${id}/summary`);
  // The fake summarizer's description is the summary it was written from.
  await expect(description(page)).toContainText("prompted: plan the docs");
  // Above the summary.
  const [d, s] = await Promise.all(
    [description(page), summary(page).locator(".ms-summary")].map((l) => l.boundingBox()),
  );
  expect((d?.y ?? 0) < (s?.y ?? 0)).toBe(true);
  await page.screenshot({ path: info.outputPath("summary.png") });
  const auto = (await description(page).textContent()) ?? "";

  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  const dialog = page.getByRole("dialog", { name });
  const field = dialog.getByRole("textbox", { name: "Description" });
  await expect(field).toHaveValue("");
  await expect(field).toHaveAttribute("placeholder", auto);
  await dialog.getByRole("button", { name: "About Description" }).click();
  await expect(page.getByRole("dialog", { name: "Description" })).toContainText("automatically");
  await page.keyboard.press("Escape");
  await field.fill("Where the docs get planned.");
  await expect(dialog.getByRole("status")).toHaveText("Saved");
  await page.screenshot({ path: info.outputPath("settings.png") });
  await dialog.getByRole("button", { name: "Close" }).click();

  await page.reload();
  await expect(description(page)).toHaveText("Where the docs get planned.");

  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await dialog.getByRole("textbox", { name: "Description" }).fill("");
  await expect(dialog.getByRole("status")).toHaveText("Saved");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.reload();
  await expect(description(page)).toHaveText(auto);
});
