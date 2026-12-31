import { expect, type Page, test } from "@playwright/test";
import { pin, pinRow, unpinAll } from "./pins";

/** Creates a space through the API and returns its id. */
async function newSpace(page: Page, title: string, parentId: string | null = null) {
  const res = await page.request.post("/api/spaces", { data: { name: title, ...(parentId && { parentId }) } });
  expect(res.ok()).toBe(true);
  return ((await res.json()) as { id: string }).id;
}

/** Two top-level spaces; the first has a child with a child of its own. */
async function tree(page: Page) {
  const stamp = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  const n = { one: `One ${stamp}`, two: `Two ${stamp}`, kid: `Kid ${stamp}`, grandkid: `Leaf ${stamp}` };
  const one = await newSpace(page, n.one);
  const two = await newSpace(page, n.two);
  const kid = await newSpace(page, n.kid, one);
  await newSpace(page, n.grandkid, kid);
  return { n, ids: { one, two, kid } };
}

const heading = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true }).getByRole("heading", { name });
const navigator = (page: Page) => page.getByRole("complementary", { name: "Navigator" });
const navRow = (page: Page, name: string) => navigator(page).locator(".ms-row", { hasText: name });

test.afterEach(({ page }) => unpinAll(page));

test("reload, the bare address and Back keep the open space, its tab, the navigator", async ({ page, viewport }) => {
  const phone = (viewport?.width ?? 0) <= 700;
  const { n, ids } = await tree(page);

  await page.goto(`/s/${ids.two}`);
  await expect(heading(page, n.two)).toBeVisible();
  await page.goto(`/s/${ids.one}`);
  await expect(heading(page, n.one)).toBeVisible();
  await page.getByRole("tablist", { name: "Space", exact: true }).getByRole("tab", { name: "Subspaces" }).click();
  await expect(page).toHaveURL(/\/subspaces$/);

  // Expand the navigator's tree below the open space.
  if (phone) await page.getByRole("button", { name: "Toggle spaces sidebar" }).click();
  await navRow(page, n.one)
    .getByRole("button", { name: `Expand ${n.one}` })
    .click();
  await navRow(page, n.kid)
    .getByRole("button", { name: `Expand ${n.kid}` })
    .click();
  await expect(navRow(page, n.grandkid)).toBeVisible();
  const place = page.url();

  const same = async (page: Page) => {
    await expect(page).toHaveURL(place);
    if (!phone) {
      await expect(heading(page, n.one)).toBeVisible();
      await expect(navRow(page, n.kid)).toBeVisible();
      await expect(navRow(page, n.grandkid)).toBeVisible();
    }
  };
  await page.reload();
  await same(page);

  const fresh = await page.context().newPage();
  await fresh.goto("/");
  await same(fresh);
  await fresh.close();

  // Back twice: past the tab, to the space before.
  await page.goBack();
  await page.goBack();
  await expect(heading(page, n.two)).toBeVisible();
});

test("Back from a tab returns to the space's chat", async ({ page }) => {
  const { n, ids } = await tree(page);
  await page.goto(`/s/${ids.one}`);
  await expect(heading(page, n.one)).toBeVisible();
  const tabs = page.getByRole("tablist", { name: "Space", exact: true });
  await tabs.getByRole("tab", { name: "Subspaces" }).click();
  await expect(page).toHaveURL(/\/subspaces$/);
  // An address without a tab would show the chat and then redirect: look once Back has settled.
  await page.evaluate(
    () =>
      new Promise((settled) => {
        addEventListener("popstate", () => setTimeout(settled, 500), { once: true });
        history.back();
      }),
  );
  await expect(tabs.getByRole("tab", { name: "Chat", selected: true })).toBeVisible({ timeout: 1000 });
});

test("a space that doesn't exist shows the error pattern, and isn't where the App comes back to", async ({ page }) => {
  const { n, ids } = await tree(page);
  await page.goto(`/s/${ids.two}`);
  await expect(heading(page, n.two)).toBeVisible();
  // The place is saved just after the space shows; don't leave before it is.
  const saved = () => page.evaluate(() => localStorage.getItem("meatspace.place"));
  await expect.poll(saved).toBe(`/s/${ids.two}`);
  await page.goto("/s/no-such-space");
  await expect(page.getByText("This space doesn’t exist")).toBeVisible();
  await expect.poll(saved).toBe(`/s/${ids.two}`);
  await page.goto("/");
  await expect(heading(page, n.two)).toBeVisible();
});

test("the navigator stays shown or hidden over a reload", async ({ page, viewport }) => {
  test.skip((viewport?.width ?? 0) <= 700, "on a phone the navigator and the open space take turns");
  const { n, ids } = await tree(page);
  await page.goto(`/s/${ids.two}`);
  await expect(heading(page, n.two)).toBeVisible();
  const shown = await navigator(page).isVisible();
  await page.getByRole("button", { name: "Toggle spaces sidebar" }).click();
  await expect(navigator(page)).toBeVisible({ visible: !shown });
  await page.reload();
  await expect(page.getByRole("button", { name: "Toggle spaces sidebar" })).toBeVisible();
  await expect(navigator(page)).toBeVisible({ visible: !shown });
});

test("with no space open, reload and the bare address bring back the navigator where it was", async ({ page }) => {
  const { n } = await tree(page);
  // Nothing open: the navigator shows, on a phone too.
  await page.goto("/?mode=folders");
  await expect(page.getByRole("button", { name: "Toggle spaces sidebar" })).toBeVisible();
  await navRow(page, n.one)
    .getByRole("button", { name: `Expand ${n.one}` })
    .click();
  await expect(navRow(page, n.kid)).toBeVisible();
  const place = page.url();
  expect(place).toMatch(/\/\?mode=folders$/);

  await page.reload();
  await expect(page).toHaveURL(place);
  await expect(navRow(page, n.kid)).toBeVisible();

  const fresh = await page.context().newPage();
  await fresh.goto("/");
  await expect(fresh).toHaveURL(place);
  await expect(navRow(fresh, n.kid)).toBeVisible();
  await fresh.close();
});

test("Back after switching spaces by a pin returns the space before, and Forward the next", async ({
  page,
  viewport,
}) => {
  const phone = (viewport?.width ?? 0) <= 700;
  const { n, ids } = await tree(page);
  await pin(page, ids.two);
  await page.goto(`/s/${ids.one}/subspaces`);
  await expect(heading(page, n.one)).toBeVisible();

  await pinRow(page)
    .getByRole("button", { name: `${n.two}, Chat`, exact: true })
    .click();
  await expect(heading(page, n.two)).toBeVisible();
  await page.goBack();
  await expect(heading(page, n.one)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/s/${ids.one}/subspaces$`));
  await page.goForward();
  await expect(heading(page, n.two)).toBeVisible();

  // On a phone, the navigator kept in the URL is where the toggle opens it after a reload.
  if (phone) {
    await page.goto(`/s/${ids.one}?mode=pinned`);
    await expect(heading(page, n.one)).toBeVisible();
    await page.reload();
    await expect(navigator(page)).toBeHidden();
    await page.getByRole("button", { name: "Toggle spaces sidebar" }).click();
    await expect(page).toHaveURL(/mode=pinned$/);
    await expect(navigator(page).getByRole("radio", { name: "Pinned" })).toBeChecked();
  }
});

test("with nothing to come back to, the App opens Home", async ({ page }) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/s\/home$/);
  await expect(heading(page, "local")).toBeVisible();
  // Home opens on its first tab (task 157's QA flow; Chat once it's the first tab).
  await expect(page.getByRole("tab").first()).toHaveAttribute("aria-selected", "true");

  // The last open space is deleted: the bare address opens Home, not the error.
  const { n, ids } = await tree(page);
  await page.goto(`/s/${ids.two}`);
  await expect(heading(page, n.two)).toBeVisible();
  await expect.poll(() => page.evaluate(() => localStorage.getItem("meatspace.place"))).toBe(`/s/${ids.two}`);
  const origin = new URL(page.url()).origin;
  // The browser's own request would carry the origin, which the CSRF check wants.
  expect((await page.request.delete(`/api/spaces/${ids.two}`, { headers: { origin } })).status()).toBe(204);
  await page.goto("/");
  await expect(heading(page, "local")).toBeVisible();
  await expect(page).toHaveURL(/\/s\/home$/);
});
