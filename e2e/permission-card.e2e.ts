import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// The fake host is one playwright.config.ts gives the server it starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const card = (page: Page) => chat(page).getByRole("region", { name: /^Permission/ });

test("a permission request is a card that collapses into a tool row marked with the answer", async ({ page }, info) => {
  const created = await page.request.post("/api/spaces", {
    data: {
      name: `Permission ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  const { id } = (await created.json()) as { id: string };
  const state = async () => ((await (await page.request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
  // The fake agent asks before each edit, the way Claude does in its default mode.
  const edit = async (path: string) =>
    expect((await page.request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: `edit ${path}` } })).ok()).toBe(
      true,
    );
  await edit("a.txt");
  await page.goto(`/s/${id}`);

  // The card shows the edit, with Allow the one filled button; the space is blocked meanwhile.
  await expect(card(page)).toContainText("Edit");
  await expect(card(page)).toContainText("a.txt");
  await expect(card(page).locator(".ms-tool-diff")).toContainText("hello, world");
  await expect(card(page).locator("button")).toHaveText(["Allow", "Always allow", "Deny"]);
  await expect(card(page).locator("button.primary")).toHaveText("Allow");
  await expect.poll(state).toBe("blocked");
  await page.screenshot({ path: info.outputPath("card.png") });

  // Allow: it runs, and the card becomes a row marked allowed.
  await card(page).getByRole("button", { name: "Allow", exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  const rows = chat(page).locator(".ms-tool");
  await expect(rows.nth(0)).toContainText("allowed");
  await expect(chat(page).getByText("edited a.txt")).toBeVisible();
  await expect.poll(state).not.toBe("blocked");

  // Deny: marked denied.
  await edit("b.txt");
  await card(page).getByRole("button", { name: "Deny" }).click();
  await expect(rows.nth(1)).toContainText("denied");
  await expect(chat(page).getByText("didn't edit b.txt")).toBeVisible();

  // Always allow: marked so, and the next edit runs without asking.
  await edit("c.txt");
  await card(page).getByRole("button", { name: "Always allow" }).click();
  await expect(rows.nth(2)).toContainText("always allowed");
  await edit("d.txt");
  await expect(chat(page).getByText("edited d.txt")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(3).locator(".ms-tool-mark")).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("answered.png") });

  // A reload shows the same rows and marks.
  await page.reload();
  await expect(rows).toHaveCount(4);
  await expect(rows.nth(1)).toContainText("denied");
});

test("a child's permission shows what it's for, who asked and when, and can be dismissed from the parent's composer", async ({
  page,
}, info) => {
  const make = async (name: string, parentId?: string) =>
    (
      (await (
        await page.request.post("/api/spaces", {
          data: {
            name: `${name} ${Date.now().toString(36)}`,
            ...(parentId && { parentId }),
            settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
          },
        })
      ).json()) as { id: string }
    ).id;
  const parent = await make("Lead");
  const child = await make("Worker", parent);
  // The fake agent's "tool" call carries a description, like Claude's Bash.
  await page.request.post(`/api/spaces/${child}/agent/prompt`, { data: { text: "tool" } });
  await page.goto(`/s/${parent}`);

  const strip = chat(page).getByRole("region", { name: "Blocked subspaces" });
  await expect(strip).toContainText("List the files in the folder");
  await strip.getByRole("button", { name: /List the files/ }).click();
  await expect(card(page)).toContainText("List the files in the folder");
  await expect(card(page)).toContainText(/asked (just now|\d+ min ago)/);
  // The raw command is folded under it.
  await expect(card(page).getByText("Run ls")).toBeHidden();
  await card(page).getByText("Show what it will run").click();
  await expect(card(page).getByText("Run ls")).toBeVisible();
  await page.screenshot({ path: info.outputPath("context.png") });

  // Dismissed: gone from the strip, still waiting in the child's own chat.
  await strip.getByRole("button", { name: /^Dismiss/ }).click();
  await expect(strip).toHaveCount(0);
  await page.goto(`/s/${child}`);
  await expect(card(page)).toContainText("List the files in the folder");
  await card(page).getByRole("button", { name: "Deny" }).click();
});

test("a card for Meatspace's own tool says which space it goes to and what is sent", async ({ page }, info) => {
  const stamp = Date.now().toString(36);
  const make = async (name: string, parentId?: string) =>
    (
      (await (
        await page.request.post("/api/spaces", {
          data: {
            name,
            ...(parentId && { parentId }),
            settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
          },
        })
      ).json()) as { id: string }
    ).id;
  const parent = await make(`Lead ${stamp}`);
  const to = await make(`Docs ${stamp}`, parent);
  const from = await make(`Sender ${stamp}`, parent);
  const text = [
    "The release notes are ready for review.",
    "<!-- shown as written --> [a link](https://example.com)",
    "Hidden: \u202Eabc",
    ...Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the details.`),
    "The last line.",
  ].join("\n");
  const prompt = `allow message_agent ${JSON.stringify({ spaceId: to, text, steer: true })}`;
  expect((await page.request.post(`/api/spaces/${from}/agent/prompt`, { data: { text: prompt } })).ok()).toBe(true);
  await page.goto(`/s/${from}`);

  await expect(card(page)).toContainText(`Send a message to`);
  await expect(card(page)).toContainText(`Lead ${stamp} › Docs ${stamp}`);
  await expect(card(page)).toContainText("<!-- shown as written --> [a link](https://example.com)");
  await expect(card(page)).toContainText("Hidden: ⟨U+202E⟩abc");
  await expect(card(page)).toContainText("Delivered into its current turn");
  await expect(card(page).locator("button")).toHaveText([/^Show all/, "Allow", "Always allow", "Deny"]);
  const box = card(page).locator(".ms-perm-text");
  const collapsed = (await box.boundingBox())?.height ?? 0;
  await page.screenshot({ path: info.outputPath("collapsed.png") });
  await card(page)
    .getByRole("button", { name: /^Show all/ })
    .click();
  expect((await box.boundingBox())?.height ?? 0).toBeGreaterThan(collapsed * 2);
  await page.screenshot({ path: info.outputPath("open.png") });

  // In the parent's chat the blocked row says the same, and opens to the same card.
  await page.goto(`/s/${parent}`);
  const row = page.getByRole("region", { name: "Blocked subspaces" });
  await expect(row).toContainText(`Send a message to Docs ${stamp}`);
  await row.getByText(`Sender ${stamp}`).click();
  await expect(row).toContainText("The release notes are ready for review.");
  await expect(row.getByRole("button", { name: "Allow", exact: true })).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: info.outputPath("parent.png") });
  await row.getByRole("button", { name: "Allow", exact: true }).click();
  await expect(row).toHaveCount(0);
});

test("a card for deleting a space names what goes with it", async ({ page }, info) => {
  const stamp = `${info.project.name}${Date.now().toString(36)}`;
  const make = async (name: string, parentId?: string, host: string = FAKE_HOST) => {
    const settings = { host, folder: { kind: "existing", path: FAKE_FOLDER } };
    const res = await page.request.post("/api/spaces", { data: { name, parentId, settings } });
    return ((await res.json()) as { id: string }).id;
  };
  const from = await make(`Boss ${stamp}`);
  const gone = await make(`Worker ${stamp}`, from);
  await make(`Helper ${stamp}`, gone);
  const prompt = `allow delete_space ${JSON.stringify({ spaceId: gone })}`;
  expect((await page.request.post(`/api/spaces/${from}/agent/prompt`, { data: { text: prompt } })).ok()).toBe(true);
  await page.goto(`/s/${from}`);
  await expect(card(page)).toContainText("Its subspace goes with it");
  await expect(card(page).getByRole("listitem")).toHaveText([`Helper ${stamp}`]);
  await page.screenshot({ path: info.outputPath("delete-card.png") });
  // One made while the card waits shows too.
  await make(`Late ${stamp}`, gone);
  await expect(card(page).getByRole("listitem")).toHaveText([`Helper ${stamp}`, `Late ${stamp}`]);
  await card(page).getByRole("button", { name: "Deny" }).click();
});
