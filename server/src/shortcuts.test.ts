import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ShortcutsSetting, shortcutsRoutes } from "./shortcuts";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "shortcuts-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const put = (id: string, body: unknown) =>
  shortcutsRoutes(new ShortcutsSetting(dir)).request(`/${id}`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

it("keeps a changed shortcut, and null puts its default back", async () => {
  expect((await put("nextSpace", { keys: ["Alt+J"] })).status).toBe(200);
  expect(new ShortcutsSetting(dir).get()).toEqual({ nextSpace: ["Alt+J"] });
  await put("nextSpace", { keys: null });
  expect(new ShortcutsSetting(dir).get()).toEqual({});
});

it("refuses a shortcut there isn't and keys that aren't", async () => {
  expect((await put("nope", { keys: [] })).status).toBe(404);
  expect((await put("nextSpace", { keys: "Alt+J" })).ok).toBe(false);
});
