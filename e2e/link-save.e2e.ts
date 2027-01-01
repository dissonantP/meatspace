// A link's page in Admin: Save stays at the bottom of the window, and leaving with changes asks to save them. On a
// Meatspace of its own, whose one link is never connected.
import { expect, type Page, test } from "@playwright/test";
import { json, linkNamed, logIn, type Server, started } from "./linked-servers";

const PROJECTS = ["phone", "tablet", "laptop", "wide"];

test.describe.configure({ mode: "serial" });
test.setTimeout(90_000);

let a: Server;

test.beforeAll(async () => {
  a = await started(8850 + PROJECTS.indexOf(test.info().project.name));
  await json(await a.api.post("/api/linked", { data: { kind: "dial", name: "server", command: ["false"] } }));
});

test.afterAll(async () => {
  await a?.stop();
});

async function open(page: Page) {
  await logIn(page, a);
  await page.goto(`${a.base}/admin/links`);
  await page.getByRole("button", { name: "server" }).click();
  const section = page.locator(".ms-admin-section");
  await expect(section.getByRole("textbox", { name: "Name" })).toHaveValue("server");
  return {
    section,
    save: section.getByRole("button", { name: "Save", exact: true }),
    on: section.getByRole("switch", { name: "On" }),
    ask: page.getByRole("dialog", { name: "Save changes?" }),
  };
}

const isOn = async () => ((await linkNamed(a, "server")) as unknown as { on: boolean }).on;

test("Save is in view from the top of the page to its end", async ({ page }, info) => {
  const { section, save, on } = await open(page);
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(save).toBeDisabled();
  await on.click();
  await expect(save).toBeEnabled();
  await expect(save).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `test-results/shots/link-save-top-${info.project.name}.png` });
  await section.evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await expect(save).toBeInViewport({ ratio: 1 });
  await expect(section.getByRole("button", { name: "Remove" })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: `test-results/shots/link-save-bottom-${info.project.name}.png` });
});

test("leaving asks: stay, discard or save", async ({ page }, info) => {
  const { section, on, ask } = await open(page);
  const before = await isOn();
  await on.click();

  await page.goBack();
  await expect(ask).toBeVisible();
  await page.screenshot({ path: `test-results/shots/link-save-ask-${info.project.name}.png` });
  await ask.getByRole("button", { name: "Stay" }).click();
  await expect(section.getByText("Not saved yet")).toBeVisible();
  await expect(page).toHaveURL(/\/admin\/links\/server$/);

  await page.goBack();
  await ask.getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(/\/admin\/links$/);
  expect(await isOn()).toBe(before);

  const again = await open(page);
  await again.on.click();
  await page.goBack();
  await again.ask.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/admin\/links$/);
  await expect.poll(isOn).toBe(!before);
});

test("saving on the way out still asks about access, and a failed save stays", async ({ page }) => {
  const { section, ask } = await open(page);
  await section.getByRole("radio", { name: "Full access" }).check();
  await page.goBack();
  await ask.getByRole("button", { name: "Save" }).click();
  const full = page.getByRole("dialog", { name: "Give server full access?" });
  await full.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL(/\/admin\/links\/server$/);
  await expect(section.getByText("Not saved yet")).toBeVisible();

  await page.route("**/api/linked/*", (route) =>
    route.request().method() === "PATCH"
      ? route.fulfill({ status: 500, json: { error: "disk full" } })
      : route.fallback(),
  );
  await page.goBack();
  await ask.getByRole("button", { name: "Save" }).click();
  await full.getByRole("button", { name: "Give full access" }).click();
  await expect(section.getByRole("alert").filter({ hasText: "disk full" })).toBeInViewport();
  await expect(page).toHaveURL(/\/admin\/links\/server$/);
  await expect(section.getByRole("radio", { name: "Full access" })).toBeChecked();

  // Still guarded after it, and a new name saved on the way out goes where asked too.
  await page.unroute("**/api/linked/*");
  await section.getByRole("radio", { name: "Isolated" }).check();
  await section.getByRole("textbox", { name: "Name" }).fill("box");
  await page.goBack();
  await ask.getByRole("button", { name: "Save" }).click();
  await expect(page).toHaveURL(/\/admin\/links$/);
  await expect(page.getByRole("button", { name: "box" })).toBeVisible();
  const [link] = await json<{ id: string }[]>(await a.api.get("/api/linked"));
  expect((await a.api.patch(`/api/linked/${link?.id}`, { data: { name: "server" } })).ok()).toBe(true);
});

test("reloading with changes asks in the browser, and what can't be saved says why", async ({ page }) => {
  const { section, ask } = await open(page);
  await section.getByRole("textbox", { name: "Name" }).fill("");
  await expect(section.getByText("Name is empty")).toBeInViewport();
  await page.goBack();
  await expect(ask).toContainText("the name is empty");
  await expect(ask.getByRole("button", { name: "Save" })).toBeDisabled();
  await ask.getByRole("button", { name: "Stay" }).click();
  const asked = page.waitForEvent("dialog");
  void page.reload().catch(() => undefined);
  const dialog = await asked;
  expect(dialog.type()).toBe("beforeunload");
  await dialog.dismiss();
});
