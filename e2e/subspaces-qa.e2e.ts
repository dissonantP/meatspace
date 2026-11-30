import { expect, type Page, test } from "@playwright/test";

// QA flows for the Subspaces tab's branch rail and New subspace (task 097), beyond e2e/subspaces.e2e.ts.

type Tree = { id: string; name: string; state: string; newUpdates: boolean; children: Tree[] };

const unique = (label: string) => `${label} ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
const subspaces = (page: Page) => page.getByRole("tabpanel", { name: "Subspaces" });
const form = (page: Page) => page.getByRole("dialog", { name: "New space" });
const all = (t: Tree): Tree[] => [t, ...t.children.flatMap(all)];

async function newSpace(page: Page, name: string, parentId?: string) {
  const res = await page.request.post("/api/spaces", { data: { name, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}
async function parentOf(page: Page, name: string) {
  const tree = (await (await page.request.get("/api/spaces")).json()) as Tree;
  return all(tree).find((s) => s.children.some((c) => c.name === name))?.id;
}

test.beforeEach(async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.removeItem("meatspace.dock"));
});

test("each child's dot shows its own state", async ({ page }) => {
  const id = await newSpace(page, unique("States"));
  const states = ["working", "blocked", "crashed", "restarting", "idle"];
  // One at a time, so they're listed in this order.
  const ids: string[] = [];
  for (const s of states) ids.push(await newSpace(page, unique(s), id));
  await page.route("**/api/spaces", async (route) => {
    const response = await route.fetch();
    const tree = (await response.json()) as Tree;
    for (const s of all(tree)) if (ids.includes(s.id)) s.state = states[ids.indexOf(s.id)] as string;
    await route.fulfill({ response, json: tree });
  });
  await page.goto(`/s/${id}/subspaces`);
  const dots = subspaces(page).getByRole("listitem").getByRole("img");
  await expect(dots).toHaveCount(states.length);
  expect(await dots.evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.state))).toEqual(states);
});

test("a child made from New subspace is listed when you go back, without a reload", async ({ page }) => {
  const id = await newSpace(page, unique("Parent"));
  await newSpace(page, unique("Sibling"), id);
  await page.goto(`/s/${id}/subspaces`);
  await subspaces(page).getByRole("button", { name: "New subspace" }).click();
  const child = unique("Child");
  await form(page).getByRole("textbox", { name: "Name" }).fill(child);
  await form(page).getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("heading", { name: child })).toBeVisible();
  expect(await parentOf(page, child)).toBe(id);

  await page.goBack();
  await expect(subspaces(page).getByRole("listitem")).toHaveCount(2);
  await expect(subspaces(page).getByRole("button", { name: child })).toBeVisible();
});

test("cancelling New subspace makes nothing", async ({ page }) => {
  const id = await newSpace(page, unique("Parent"));
  await page.goto(`/s/${id}/subspaces`);
  await subspaces(page).getByRole("button", { name: "New subspace" }).click();
  const name = unique("Never");
  await form(page).getByRole("textbox", { name: "Name" }).fill(name);
  await form(page).getByRole("button", { name: "Cancel" }).click();
  await expect(form(page)).toBeHidden();
  await expect(subspaces(page).getByText("No subspaces")).toBeVisible();
  expect(await parentOf(page, name)).toBeUndefined();
});

test("New subspace from the keyboard, two levels down, presets that space as parent", async ({ page }) => {
  const top = unique("Top");
  const id = await newSpace(page, top);
  const mid = unique("Mid");
  const midId = await newSpace(page, mid, id);
  await page.goto(`/s/${id}/subspaces`);
  await subspaces(page).getByRole("button", { name: mid }).click();
  await expect(page.getByRole("heading", { name: mid })).toBeVisible();
  await page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Subspaces" }).click();
  await expect(subspaces(page).locator(".ms-rail-parent")).toHaveText(mid);

  await subspaces(page).getByRole("button", { name: "New subspace" }).focus();
  await page.keyboard.press("Enter");
  await expect(form(page).getByRole("combobox", { name: "Parent" })).toHaveText(mid);
  const deep = unique("Deep");
  await form(page).getByRole("textbox", { name: "Name" }).fill(deep);
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: deep })).toBeVisible();
  expect(await parentOf(page, deep)).toBe(midId);
});
