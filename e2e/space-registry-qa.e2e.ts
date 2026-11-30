import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA flows for space descriptions (task 165), beyond e2e/space-registry.e2e.ts: typed key by key,
// a space with no activity, and whitespace. Needs the fake host and summarizer.
test.skip(
  !!process.env.MEATSPACE_E2E_URL,
  "needs the fake host and summarizer of the server playwright.config.ts starts",
);

const settings = { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } };
const uniq = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
async function newSpace(page: Page, name: string) {
  const res = await page.request.post("/api/spaces", { data: { name, settings } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
const summary = (page: Page) => page.getByRole("tabpanel", { name: "Summary" });
const description = (page: Page) => summary(page).getByRole("region", { name: "What it's for" });
const openSettings = async (page: Page, name: string) => {
  await page.getByRole("region", { name, exact: true }).getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  return page.getByRole("dialog", { name });
};

test("a space with no activity shows no description; one typed key by key, spaces and all, is kept", async ({
  page,
}, info) => {
  const name = `Typed ${uniq()}`;
  const id = await newSpace(page, name);
  await page.goto(`/s/${id}/summary`);
  await expect(summary(page).getByText("Nothing new")).toBeVisible();
  await expect(description(page)).toHaveCount(0);

  const dialog = await openSettings(page, name);
  const field = dialog.getByRole("textbox", { name: "Description" });
  await expect(field).not.toHaveAttribute("placeholder");
  await field.pressSequentially("Plans the docs for the next release.", { delay: 40 });
  await expect(dialog.getByRole("status")).toHaveText("Saved");
  await expect(field).toHaveValue("Plans the docs for the next release.");
  await dialog.getByRole("button", { name: "Close" }).click();

  await page.reload();
  await expect(description(page).locator("p")).toHaveText("Plans the docs for the next release.");
  await page.screenshot({ path: info.outputPath("summary.png") });
  const space = await (await page.request.get(`/api/spaces/${id}`)).json();
  expect(space.settings.description).toBe("Plans the docs for the next release.");

  // Whitespace only clears it in the dialog; the API refuses a blank one.
  const again = await openSettings(page, name);
  await again.getByRole("textbox", { name: "Description" }).fill("   ");
  await expect(again.getByRole("status")).toHaveText("Saved");
  await again.getByRole("button", { name: "Close" }).click();
  await page.reload();
  await expect(summary(page).getByText(/^Nothing new/)).toBeVisible();
  await expect(description(page)).toHaveCount(0);
  expect((await (await page.request.get(`/api/spaces/${id}`)).json()).settings.description).toBeUndefined();
  const blank = await page.request.patch(`/api/spaces/${id}`, { data: { settings: { description: " " } } });
  expect(blank.status()).toBe(400);
});
