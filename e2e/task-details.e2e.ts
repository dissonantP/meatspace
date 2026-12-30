import { expect, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// Task 511: a task's details open in a dialog, the same from all three boards.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const LONG = "Move the garden's watering timers off the old controller and onto the new one before the frost";

test("a card opens its details from every board, and Escape closes them", async ({ page }, info) => {
  const shot = async (name: string) => {
    const path = process.env.QA_SHOTS && `${process.env.QA_SHOTS}/${name}-${info.project.name}.png`;
    if (path) await page.screenshot({ path });
  };
  await page.goto("/");
  if (process.env.QA_WIDTH) await page.setViewportSize({ width: Number(process.env.QA_WIDTH), height: 900 });
  const origin = new URL(page.url()).origin;
  const res = await page.request.post("/api/spaces", {
    data: {
      name: `Garden ${Date.now().toString(36)}`,
      settings: { host: FAKE_HOST, folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(res.ok()).toBe(true);
  const { id } = (await res.json()) as { id: string };
  const space = { id, name: "Garden", color: "#2f7d4f" };
  const sub = (key: string, title: string, status: string, more: object = {}) => ({
    key,
    id: key,
    title,
    space,
    status,
    ...more,
  });
  const ask = {
    kind: "asked",
    text: "The new controller has only four zones and the old one ran five.\n\nShould the herb bed share a zone with the tomatoes, or do you want a second controller?",
  };
  const doneAt = new Date(Date.now() - 3_600_000).toISOString();
  const top = sub("top", LONG, "blocked", {
    ask,
    asks: ["a", "b"],
    by: [{ id: "shed", name: "Shed wiring and sensors", color: "#c02080" }],
    subtasks: [
      sub("s1", LONG, "done", { doneAt }),
      sub("s2", "Label every hose at both ends so the zones can be told apart", "blocked", {
        ask,
        subtasks: [
          sub("s3", "Count the hoses that are left over from last summer's layout", "running"),
          sub("s4", "Order more labels", "queued", { starts: { on: "agent_free" } }),
        ],
      }),
    ],
  });
  await page.route("**/api/requests?**", (route) =>
    route.fulfill({
      json: {
        blocked: [top],
        running: [sub("r", "Plant the winter beans along the south fence", "running")],
        queued: [sub("q", "Order seed", "queued", { starts: { on: "agent_free" } })],
        sleeping: [],
        done: [],
        older: false,
      },
    }),
  );
  const dialog = page.getByRole("dialog", { name: LONG });
  const check = async (where: string, board: ReturnType<typeof page.locator>) => {
    await expect(board.getByRole("button", { name: LONG })).toBeVisible();
    await shot(`${where}-board`);
    await board.getByRole("button", { name: LONG }).click();
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("do you want a second controller?").first()).toBeVisible();
    // Subtasks under a subtask are closed until its arrow is pressed.
    await expect(dialog.getByText("Count the hoses", { exact: false })).toHaveCount(0);
    await dialog.getByRole("button", { name: /^Expand Label every hose/ }).click();
    await expect(dialog.getByText("Count the hoses", { exact: false })).toBeVisible();
    // Over its own chat there is none to open.
    await expect(dialog.getByRole("button", { name: "Open chat" })).toBeVisible({ visible: where !== "drop" });
    for (const name of ["Finish", "Edit", "Remove", "Feedback"])
      await expect(dialog.getByRole("button", { name })).toBeVisible();
    await shot(`${where}-details`);
    // Nothing is wider than the dialog.
    expect(await dialog.evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
    await dialog.getByRole("button", { name: "Close" }).click();
    await expect(dialog).toBeHidden();
    await expect(board.getByRole("button", { name: LONG })).toBeVisible();
  };

  await page.goto("/tracker");
  await check("tracker", page.getByRole("region", { name: "Tracker" }));
  await page.goto(`/s/${id}/tracker`);
  await check("tab", page.getByRole("tabpanel", { name: "Tasks" }));
  // A phone's Back is the same request to the browser as Escape.
  await page.getByRole("button", { name: LONG }).click();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(page).toHaveURL(new RegExp(`/s/${id}/tracker$`));

  await page.goto(`/s/${id}/chat`);
  await page.getByRole("button", { name: "Task board" }).click();
  await check("drop", page.getByRole("region", { name: "Task board" }));

  await page.evaluate(() => localStorage.setItem("meatspace.look", JSON.stringify({ scheme: "paper" })));
  await page.goto(`/s/${id}/tracker`);
  await check("light", page.getByRole("tabpanel", { name: "Tasks" }));

  await page.request.delete(`/api/spaces/${id}`, { headers: { origin } });
});
