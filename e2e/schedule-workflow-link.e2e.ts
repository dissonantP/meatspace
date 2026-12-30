import { expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Task 554: a schedule links to the workflow it runs.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const unique = (label: string) => `${label}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/** A space with a workflow and a schedule that runs it. */
async function seed(page: Page) {
  await page.goto("/");
  const space = await page.request.post("/api/spaces", {
    data: {
      name: unique("Orchard"),
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(space.ok()).toBe(true);
  const { id: spaceId } = (await space.json()) as { id: string };
  const flow = unique("pruning");
  expect((await page.request.post("/api/flows", { data: { name: flow } })).ok()).toBe(true);
  const name = unique("Prune");
  const task = await page.request.post("/api/tasks", {
    data: {
      name,
      spaceId,
      schedule: "0 9 * * *",
      action: { kind: "workflow", workflow: flow },
      enabled: false,
      showInWhatsNew: false,
    },
  });
  expect(task.ok()).toBe(true);
  const { id: schedule } = (await task.json()) as { id: string };
  return { spaceId, flow, name, schedule };
}

for (const where of ["Admin", "a space"] as const) {
  test(`in ${where}, a schedule's row and dialog link to its workflow, and Back returns`, async ({ page }, info) => {
    const { spaceId, flow, name } = await seed(page);
    const list = where === "Admin" ? "/admin/tasks" : `/s/${spaceId}/tasks`;
    const editor = where === "Admin" ? `/admin/workflows/${flow}` : `/s/${spaceId}/tasks/${flow}`;
    const atEditor = async () => {
      await expect(page).toHaveURL(new RegExp(`${editor}$`));
      await expect(page.locator('iframe[title="Workflow editor"]')).toBeVisible();
    };
    const back = async () => {
      await page.getByRole("button", { name: "Back", exact: true }).click();
      await expect(page).toHaveURL(new RegExp(`${list}$`));
    };
    await page.goto(list);
    const row = page.getByRole("row", { name: `Edit ${name}` });
    const dialog = page.getByRole("dialog", { name });

    const link = row.getByRole("link", { name: flow });
    await expect(link).toHaveAttribute("href", editor);
    await page.screenshot({ path: info.outputPath(`${where.replace("a ", "")}-row.png`) });
    await link.click();
    await atEditor();
    await expect(dialog).toBeHidden();
    await back();
    // By keyboard too, without the row's own Enter.
    await link.press("Enter");
    await atEditor();
    await expect(dialog).toBeHidden();
    await back();

    // The rest of the row still opens the schedule.
    await row.getByText(name, { exact: true }).click();
    await expect(dialog.getByRole("link", { name: "Go to workflow" })).toHaveAttribute("href", editor);
    await page.screenshot({ path: info.outputPath(`${where.replace("a ", "")}-dialog.png`) });
    // An edit that can be saved is, on the way.
    const renamed = `${name} again`;
    await dialog.getByRole("textbox", { name: "Name" }).fill(renamed);
    await dialog.getByRole("link", { name: "Go to workflow" }).click();
    await atEditor();
    await back();
    await expect(page.getByRole("row", { name: `Edit ${renamed}` })).toBeVisible();

    // One that can't be is asked about first.
    await page
      .getByRole("row", { name: `Edit ${renamed}` })
      .getByText(renamed, { exact: true })
      .click();
    const open = page.getByRole("dialog", { name: renamed });
    await open.getByRole("textbox", { name: "Schedule" }).fill("never");
    await open.getByRole("link", { name: "Go to workflow" }).click();
    const ask = page.getByRole("dialog", { name: "Discard changes" });
    await expect(ask).toBeVisible();
    await page.screenshot({ path: info.outputPath(`${where.replace("a ", "")}-discard.png`) });
    await ask.getByRole("button", { name: "Cancel" }).click();
    await expect(open.getByRole("textbox", { name: "Schedule" })).toHaveValue("never");
    await expect(page).toHaveURL(new RegExp(`${list}$`));
    await open.getByRole("link", { name: "Go to workflow" }).click();
    await ask.getByRole("button", { name: "Discard changes" }).click();
    await atEditor();
  });
}

test("a deleted workflow has no link and still says it's deleted", async ({ page }) => {
  const { flow, name } = await seed(page);
  const { version } = (await (await page.request.get(`/api/flows/${flow}`)).json()) as { version: string };
  expect((await page.request.delete(`/api/flows/${flow}`, { headers: { "if-match": version } })).ok()).toBe(true);
  await page.goto("/admin/tasks");
  const row = page.getByRole("row", { name: `Edit ${name}` });
  await expect(row.getByText("workflow deleted")).toBeVisible();
  await expect(row.getByRole("link")).toHaveCount(0);
  await row.getByText(name, { exact: true }).click();
  const dialog = page.getByRole("dialog", { name });
  await expect(dialog.getByRole("combobox", { name: "Workflow" })).toContainText(`${flow} (deleted)`);
  await expect(dialog.getByRole("link", { name: "Go to workflow" })).toBeHidden();
});

test("a schedule opened from a task card links to its workflow in its space, and Back returns", async ({ page }) => {
  const { spaceId, flow, name, schedule } = await seed(page);
  await page.route("**/api/requests?**", (route) => {
    const card = { key: name, title: name, schedule, space: { id: spaceId, name: "Orchard" }, status: "queued" };
    return route.fulfill({
      json: { blocked: [], running: [], queued: [card], sleeping: [], done: [], older: false },
    });
  });
  await page.goto(`/tracker/${spaceId}`);
  // The card's details, then its Edit.
  await page.getByRole("button", { name, exact: true }).click();
  await page.getByRole("dialog", { name }).getByRole("button", { name: "Edit" }).click();
  await page.getByRole("dialog", { name }).getByRole("link", { name: "Go to workflow" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${spaceId}/tasks/${flow}$`));
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/tracker/${spaceId}$`));
});

// Same task: a workflow's marks are badges that say what they mean, and New comes first.
test("a workflow's badges say when it runs and that only you start it, and New is first", async ({ page }, info) => {
  const { spaceId, flow } = await seed(page);
  const { id: schedule } = await (
    await page.request.post("/api/tasks", {
      data: {
        name: unique("Daily"),
        spaceId,
        schedule: "0 8 * * *",
        action: { kind: "workflow", workflow: flow },
        enabled: true,
        showInWhatsNew: false,
      },
    })
  ).json();
  const { version } = (await (await page.request.get(`/api/flows/${flow}`)).json()) as { version: string };
  const changed = await page.request.patch(`/api/flows/${flow}`, {
    headers: { "if-match": version },
    data: { autoStart: false },
  });
  expect(changed.ok()).toBe(true);
  try {
    for (const [where, address, make] of [
      ["Admin", "/admin/workflows", "New workflow"],
      ["space", `/s/${spaceId}/tasks`, "New workflow"],
    ] as const) {
      await page.goto(address);
      if (where === "space") await page.getByRole("button", { name: "All workflows" }).click();
      const row = page.locator(".ms-row").filter({ hasText: flow }).first();
      await expect(row.getByText("Only you start it", { exact: true })).toBeVisible();
      await expect(row.getByText("Every day at 8:00")).toBeVisible();
      await expect(page.getByText("A workflow is a set of steps")).toBeVisible();
      const box = async (l: ReturnType<typeof page.locator>) => (await l.boundingBox())?.y ?? Number.NaN;
      expect(await box(page.getByRole("button", { name: make }))).toBeLessThan(await box(row));
      await page.screenshot({ path: info.outputPath(`${where}-workflows.png`) });
    }
  } finally {
    await page.request.delete(`/api/tasks/${schedule}`);
  }
});
