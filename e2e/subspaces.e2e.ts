import { expect, type Page, test } from "@playwright/test";

// The Subspaces tab's branch rail and New subspace (task 097).

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

const subspaces = (page: Page) => page.getByRole("tabpanel", { name: "Subspaces" });
const form = (page: Page) => page.getByRole("dialog", { name: "New space" });

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("meatspace.dock"));
});

test("the rail joins the space to its children, each with its count right after its name", async ({ page }) => {
  const parent = unique("Parent");
  const [one, two] = [unique("One"), unique("Two")];
  const id = await newSpace(page, parent);
  const oneId = await newSpace(page, one, id);
  await newSpace(page, two, id);
  await newSpace(page, unique("Kid"), oneId);
  await newSpace(page, unique("Kid"), oneId);
  await page.goto(`/s/${id}/subspaces`);

  const tab = subspaces(page);
  await expect(tab.locator(".ms-rail-parent")).toHaveText(parent);
  const kids = tab.getByRole("list", { name: "Subspaces" }).getByRole("listitem");
  await expect(kids).toHaveCount(2);

  // Each child hangs off the rail: an elbow from the line into its row.
  for (const kid of await kids.all()) {
    const elbow = await kid.evaluate((li) => getComputedStyle(li, "::before"));
    expect(elbow.borderLeftStyle).toBe("solid");
    expect(elbow.borderBottomStyle).toBe("solid");
  }
  // The line runs on past every child but the last.
  expect(await kids.first().evaluate((li) => getComputedStyle(li, "::after").borderLeftStyle)).toBe("solid");
  expect(await kids.last().evaluate((li) => getComputedStyle(li, "::after").content)).toBe("none");

  const name = tab.getByRole("button", { name: one });
  const count = tab.getByTitle("2 subspaces");
  await expect(count).toHaveText("2");
  const [n, c] = [await name.boundingBox(), await count.boundingBox()];
  expect((c?.x ?? 0) - ((n?.x ?? 0) + (n?.width ?? 0))).toBeLessThan(2);
  await expect(tab.locator(".ms-subspaces-count")).toHaveCount(1);

  await name.click();
  await expect(page.getByRole("heading", { name: one })).toBeVisible();
});

test("New subspace opens the form with this space as parent, and the new child shows", async ({ page }) => {
  const parent = unique("Parent");
  const id = await newSpace(page, parent);
  await page.goto(`/s/${id}/subspaces`);
  await expect(subspaces(page).getByText("No subspaces")).toBeVisible();

  await subspaces(page).getByRole("button", { name: "New subspace" }).click();
  await expect(form(page).getByRole("combobox", { name: "Parent" })).toHaveText(parent);
  const child = unique("Child");
  await form(page).getByRole("textbox", { name: "Name" }).fill(child);
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(form(page)).toBeHidden();
  await expect(page.getByRole("heading", { name: child })).toBeVisible();

  await page.goto(`/s/${id}/subspaces`);
  await expect(subspaces(page).getByRole("button", { name: child })).toBeVisible();
  await expect(subspaces(page).getByText("No subspaces")).toHaveCount(0);
});
