import { tmpdir } from "node:os";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { FAKE_FOLDER, FAKE_HOST } from "../playwright.config";

// QA for task 178: a task or host command an agent sets through app_api waits on its permission card.
// Needs the fake agent host of the server playwright.config.ts starts.
test.skip(!!process.env.MEATSPACE_E2E_URL, "needs the fake host of the server playwright.config.ts starts");

const chat = (page: Page) => page.getByRole("tabpanel", { name: "Chat" });
const card = (page: Page) => chat(page).getByRole("region", { name: /^Permission/ });

async function newSpace(request: APIRequestContext) {
  const created = await request.post("/api/spaces", {
    data: {
      name: `CmdQA ${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`,
      settings: { host: FAKE_HOST, permissionMode: "default", folder: { kind: "existing", path: FAKE_FOLDER } },
    },
  });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  /** Has the space's agent call app_api, as `mcp app_api <json>`. */
  const api = async (args: unknown) =>
    expect(
      (
        await request.post(`/api/spaces/${id}/agent/prompt`, { data: { text: `mcp app_api ${JSON.stringify(args)}` } })
      ).ok(),
    ).toBe(true);
  const state = async () => ((await (await request.get(`/api/spaces/${id}`)).json()) as { state: string }).state;
  return { id, api, state };
}

/** A space on this machine, where tasks run; returns its id and the folder they run in. */
async function localSpace(request: APIRequestContext) {
  const created = await request.post("/api/spaces", { data: { name: `CmdQA here ${Date.now().toString(36)}` } });
  expect(created.ok()).toBe(true);
  const { id } = (await created.json()) as { id: string };
  const folder = (await (await request.post("/api/terminals/start-folder", { data: { spaceId: id } })).json()) as {
    path: string;
  };
  return { id: id as string, folder: folder.path };
}

const tasksOf = async (request: APIRequestContext, id: string) =>
  (await (await request.get(`/api/tasks?space=${id}`)).json()) as { name: string; action: { command?: string } }[];

test("task: the card names it and shows the cd and the whole command; Deny saves nothing, Allow saves it, across a reload", async ({
  page,
}, info) => {
  const { id, api, state } = await newSpace(page.request);
  const here = await localSpace(page.request);
  await page.goto(`/s/${id}`);
  // Prime the agent so its first turn is done.
  const long = `rsync -a --delete ${"/some/really/long/path/segment".repeat(6)} /backup/target && echo "done at $(date)"\necho second line`;
  const body = (command: string) => ({
    name: "Nightly backup",
    spaceId: here.id,
    schedule: "0 3 * * *",
    action: { kind: "process", command },
  });
  await api({ method: "POST", path: "/api/tasks", body: body(long) });

  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText("Save task “Nightly backup”");
  const code = card(page).locator("pre").first();
  await expect(code).toContainText(`cd '${here.folder}'`);
  await expect(code).toContainText("echo second line");
  await expect(code).toContainText('echo "done at $(date)"');
  // Every character of it shows, nothing clipped or scrolled away.
  const clip = await code.evaluate((el) => {
    const out = el.closest(".ms-perm-out") as HTMLElement | null;
    return {
      x: el.scrollWidth - el.clientWidth,
      y: el.scrollHeight - el.clientHeight,
      outY: out ? out.scrollHeight - out.clientHeight : 0,
      right: el.getBoundingClientRect().right,
      vw: window.innerWidth,
    };
  });
  expect(clip.x, JSON.stringify(clip)).toBeLessThanOrEqual(0);
  expect(clip.y, JSON.stringify(clip)).toBeLessThanOrEqual(0);
  expect(clip.outY, JSON.stringify(clip)).toBeLessThanOrEqual(0);
  expect(clip.right, JSON.stringify(clip)).toBeLessThanOrEqual(clip.vw);
  await expect(card(page).locator("button")).toHaveText(["Allow", "Deny"]);
  await expect.poll(state).toBe("blocked");
  await page.screenshot({ path: info.outputPath("task-card.png"), fullPage: true });

  // A reload while it waits shows the same card.
  await page.reload();
  await expect(card(page)).toContainText("Save task “Nightly backup”");

  await card(page).getByRole("button", { name: "Deny" }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("denied");
  expect(await tasksOf(page.request, here.id)).toEqual([]);
  await page.screenshot({ path: info.outputPath("task-denied.png"), fullPage: true });

  await api({ method: "POST", path: "/api/tasks", body: body("echo hi") });
  await card(page).getByRole("button", { name: "Allow", exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("201");
  expect((await tasksOf(page.request, here.id)).map((t) => t.action.command)).toEqual(["echo hi"]);
  await expect.poll(state).not.toBe("blocked");

  // After a reload, nothing is left waiting and the saved task is still there.
  await page.reload();
  await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("201");
  await expect(card(page)).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("task-after-reload.png"), fullPage: true });
});

test("host: the card shows the prefix and command; Allow saves, Deny keeps the old", async ({ page }, info) => {
  const { id, api } = await newSpace(page.request);
  const name = `qa178-${info.project.name}`;
  const hostOf = async () =>
    ((await (await page.request.get("/api/hosts")).json()) as { name: string; prefix?: string[] }[]).find(
      (h) => h.name === name,
    );
  await page.goto(`/s/${id}`);
  const settings = { command: ["ssh", "-T", "box", "claude-agent-acp"], roots: [tmpdir()] };
  await api({ method: "PUT", path: `/api/hosts/${name}`, body: settings });
  await expect(card(page)).toContainText(`Save host “${name}”`);
  await expect(card(page).locator("pre").first()).toContainText("ssh -T box claude-agent-acp");
  await page.screenshot({ path: info.outputPath("host-card.png"), fullPage: true });
  await card(page).getByRole("button", { name: "Allow", exact: true }).click();
  await expect(card(page)).toHaveCount(0);
  await expect.poll(hostOf).toBeTruthy();

  await api({ method: "PUT", path: `/api/hosts/${name}`, body: { ...settings, prefix: ["ssh", "-T", "my box"] } });
  await expect(card(page)).toContainText(`Change host “${name}”`);
  await expect(card(page).locator("pre").first()).toContainText("ssh -T 'my box'");
  await page.screenshot({ path: info.outputPath("host-change-card.png"), fullPage: true });
  await card(page).getByRole("button", { name: "Deny" }).click();
  await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("denied");
  expect((await hostOf())?.prefix).toBeUndefined();

  expect((await page.request.delete(`/api/hosts/${name}`)).ok()).toBe(true);
});

test("phone 390x844: the card and its whole command fit", async ({ page }, info) => {
  test.skip(info.project.name !== "phone", "phone only");
  await page.setViewportSize({ width: 390, height: 844 });
  const { id, api } = await newSpace(page.request);
  const here = await localSpace(page.request);
  await page.goto(`/s/${id}`);
  const command = `find . -name '*.log' -mtime +7 -exec rm -f {} + && curl -fsS https://example.invalid/hooks/${"x".repeat(80)}`;
  await api({
    method: "POST",
    path: "/api/tasks",
    body: { name: "Clean logs", spaceId: here.id, schedule: "0 3 * * *", action: { kind: "process", command } },
  });
  const code = card(page).locator("pre").first();
  await expect(code).toContainText("x".repeat(80));
  const box = await code.boundingBox();
  expect(box && box.x >= 0 && box.x + box.width <= 390, JSON.stringify(box)).toBe(true);
  for (const b of await card(page).locator("button").all()) {
    const r = await b.boundingBox();
    expect(r && r.x + r.width <= 390, JSON.stringify(r)).toBe(true);
  }
  await page.screenshot({ path: info.outputPath("phone-390-card.png"), fullPage: true });
  await card(page).getByRole("button", { name: "Deny" }).click();
  await expect(card(page)).toHaveCount(0);
});

test("moving a space with tasks: one card lists each task's new cd and command", async ({ page }, info) => {
  const { id, api } = await newSpace(page.request);
  const here = await localSpace(page.request);
  for (const [name, command] of [
    ["Nightly backup", "rsync -a ./ /backup/target"],
    ["Clean logs", "find . -name '*.log' -mtime +7 -delete"],
  ])
    expect(
      (
        await page.request.post("/api/tasks", {
          data: { name, spaceId: here.id, schedule: "0 3 * * *", action: { kind: "process", command } },
        })
      ).ok(),
    ).toBe(true);
  await page.goto(`/s/${id}`);
  await api({ method: "PATCH", path: `/api/spaces/${here.id}`, body: { settings: { folder: { kind: "auto" } } } });
  await expect(card(page)).toContainText("Move tasks “Nightly backup”, “Clean logs”");
  const blocks = card(page).locator("pre");
  await expect(blocks).toHaveCount(2);
  await expect(blocks.nth(0)).toContainText("rsync -a ./ /backup/target");
  await expect(blocks.nth(1)).toContainText("find . -name '*.log' -mtime +7 -delete");
  await page.screenshot({ path: info.outputPath("move-card.png"), fullPage: true });
  await card(page).getByRole("button", { name: "Deny" }).click();
  await expect(chat(page).locator(".ms-chat-agent").last()).toContainText("denied");
});
