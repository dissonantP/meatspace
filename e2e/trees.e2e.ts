import { expect, type Page, test } from "@playwright/test";

// Every tree starts closed but for what's picked; an arrow opens a node, its name picks it (task 555).

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function makeSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** A top space with a child and a grandchild under Home. */
async function branch(page: Page) {
  const n = { top: unique("Top"), mid: unique("Mid"), deep: unique("Deep") };
  const top = await makeSpace(page, n.top);
  const mid = await makeSpace(page, n.mid, top);
  const deep = await makeSpace(page, n.deep, mid);
  return { n, ids: { top, mid, deep } };
}

async function newSchedule(page: Page) {
  await page.goto("/admin/tasks");
  await page.getByText("New schedule", { exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New schedule" });
  const select = dialog.getByRole("combobox", { name: "Space" });
  const item = (name: string) => page.getByRole("treeitem", { name, exact: true });
  return { select, item };
}

test("a space dropdown opens closed; the arrow opens, the name picks, and the pick is in view next time", async ({
  page,
}, info) => {
  const { n } = await branch(page);
  const { select, item } = await newSchedule(page);
  await select.click();
  await expect(item("local")).toHaveAttribute("aria-expanded", "true");
  await expect(item(n.top)).toHaveAttribute("aria-expanded", "false");
  await expect(item(n.mid)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("select-closed.png") });

  await item(n.top).getByTitle(`Expand ${n.top}`).click();
  await expect(item(n.mid)).toBeVisible();
  await expect(item(n.deep)).toHaveCount(0);
  await item(n.mid).getByTitle(`Expand ${n.mid}`).click();
  await item(n.deep).click();
  await expect(select).toHaveText(n.deep);

  await select.click();
  await expect(item(n.deep)).toHaveAttribute("aria-selected", "true");
  await page.screenshot({ path: info.outputPath("select-picked.png") });
});

test("a space dropdown by keyboard: Right and Left open and close, typing finds inside a closed parent", async ({
  page,
}) => {
  const { n } = await branch(page);
  const { select, item } = await newSchedule(page);
  await select.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.type(n.top);
  await page.keyboard.press("ArrowRight");
  await expect(item(n.mid)).toBeVisible();
  await page.keyboard.press("ArrowLeft");
  await expect(item(n.mid)).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.keyboard.press("Enter");
  await page.keyboard.type(n.deep);
  await expect(item(n.deep)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(select).toHaveText(n.deep);
});

// Its "None" is no part of the tree, so Home is still the one top space, and open.
test("Send the result to opens closed, with Home open under None", async ({ page }, info) => {
  const { n } = await branch(page);
  await newSchedule(page);
  const dialog = page.getByRole("dialog", { name: "New schedule" });
  await dialog.getByRole("radio", { name: "Command" }).check();
  await dialog.getByRole("combobox", { name: "Send the result to" }).click();
  const item = (name: string) => page.getByRole("treeitem", { name, exact: true });
  await expect(item("None")).toBeVisible();
  await expect(item(n.top)).toHaveAttribute("aria-expanded", "false");
  await expect(item(n.mid)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("result-to.png") });
});

test("the move dialog opens only the way to the space, and remembers what was opened", async ({ page }, info) => {
  const { n, ids } = await branch(page);
  const other = await branch(page);
  await page.goto(`/s/${ids.deep}`);
  const view = page.getByRole("region", { name: n.deep, exact: true });
  const dialog = page.getByRole("dialog", { name: `Move ${n.deep}` });
  const row = (name: string) => dialog.getByRole("button", { name, exact: true });
  const openMove = async () => {
    await view.getByRole("button", { name: "More" }).click();
    await page.getByRole("menuitem", { name: "Move to…" }).click();
  };
  await openMove();
  await expect(row(n.deep)).toBeVisible();
  await expect(row(other.n.top)).toBeVisible();
  await expect(row(other.n.mid)).toHaveCount(0);
  await row(other.n.top).focus();
  await page.keyboard.press("ArrowRight");
  await expect(row(other.n.mid)).toBeVisible();
  await page.screenshot({ path: info.outputPath("move-space.png") });
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await openMove();
  await expect(row(other.n.mid)).toBeVisible();
});

test("the chosen-spaces switches are a closed tree", async ({ page }, info) => {
  const { n } = await branch(page);
  const settings = await (await page.request.get("/api/notifications")).json();
  await page.goto("/admin/notifications");
  await page.getByRole("radio", { name: "Chosen spaces" }).check();
  const toggle = (name: string) => page.getByRole("switch", { name, exact: true });
  await expect(toggle(n.top)).toBeVisible();
  await expect(toggle(n.mid)).toHaveCount(0);
  await page.getByRole("button", { name: `Expand ${n.top}` }).click();
  await toggle(n.mid).check();
  await expect(toggle(n.mid)).toBeChecked();
  await page.screenshot({ path: info.outputPath("notifications.png"), fullPage: true });
  await page.reload();
  // What's chosen is in view.
  await expect(toggle(n.mid)).toBeChecked();
  await toggle(n.mid).uncheck();
  await page.request.patch("/api/notifications", { data: { sendMode: settings.sendMode } });
});
