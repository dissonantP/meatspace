import { readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { json, logIn, type Server, started } from "./linked-servers";

// The note by the mode (task 597), on a server of its own: what a message over a link leaves in the session's record
// is written there, as a restart finds it.

const PROJECTS = ["phone", "tablet", "laptop", "wide"];
test.setTimeout(120_000);

let server: Server;
test.afterAll(async () => {
  await server?.api.dispose();
  await server?.stop();
});

test("says whose message has it in Manual, through a restart, until you write", async ({ page }, info) => {
  server = await started(8750 + 10 * PROJECTS.indexOf(info.project.name));
  const { id } = await json<{ id: string }>(
    await server.api.post("/api/spaces", {
      data: { name: "Support", settings: { host: "fake", folder: { kind: "existing", path: tmpdir() } } },
    }),
  );
  const say = async (text: string) => {
    expect((await server.api.post(`/api/spaces/${id}/agent/prompt`, { data: { text } })).ok()).toBe(true);
    await expect
      .poll(async () => (await json<{ state: string }>(await server.api.get(`/api/spaces/${id}`))).state)
      .toBe("idle");
  };
  await say("reply with Done.");
  await server.stop();
  const file = join(server.config, "data", "sessions.json");
  const records = JSON.parse(readFileSync(file, "utf8"));
  const [record] = records;
  // The modes under Claude's names for them, which the scripted agent doesn't use.
  const named: Record<string, string> = { default: "Manual", auto: "Auto" };
  for (const mode of record.offered.modes.availableModes) mode.name = named[mode.id] ?? mode.name;
  Object.assign(record, { mode: "default", modeBefore: "auto", askFrom: "debian" });
  writeFileSync(file, JSON.stringify(records));
  await server.start();

  await logIn(page, server);
  await page.goto(`${server.base}/s/${id}`);
  const note = page.getByText("Manual until you write: message from debian");
  await expect(note).toBeVisible();
  await page.reload();
  await expect(note).toBeVisible();
  await page.screenshot({ path: info.outputPath("held-mode.png") });

  await say("the user writes");
  await expect(note).toHaveCount(0);
});
