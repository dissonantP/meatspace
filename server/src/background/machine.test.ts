import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { Hono } from "hono";
import { afterEach, expect, test, vi } from "vitest";
import { saveClientConfig } from "../client/config";
import { run } from "../client/run";
import { writerRoutes } from "../client/writer";
import { MachineLevels } from "../machines/levels";
import { Machines } from "../machines/machines";
import { fakeBox } from "../machines/testing/box";
import type { WriteRequest } from "../machines/writer-api";
import { BackgroundWork, Unavailable, type Writers } from "./machine";

const temp = () => mkdtempSync(join(tmpdir(), "background-"));
afterEach(() => vi.unstubAllEnvs());

/** A `claude` on PATH that says it's logged in with `method`, and writes what it was run with. */
function fakeClaude(method = "claude.ai") {
  const bin = temp();
  const status = JSON.stringify({ loggedIn: method !== "none", authMethod: method, apiProvider: "firstParty" });
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
if [ "$1" = auth ]; then echo '${status}'; exit; fi
printf 'args: %s\\n' "$*"; echo "key: $ANTHROPIC_API_KEY"; printf 'got: \\033[31m'; cat
`,
  );
  chmodSync(join(bin, "claude"), 0o700);
  vi.stubEnv("PATH", `${bin}${delimiter}${process.env.PATH}`);
}

/** A machine "box" with the client's real /writer, and no connection in between. */
function setup({ level = "full", connected = true, writes = true, needs = undefined as string | undefined } = {}) {
  const dir = temp();
  const app = new Hono().route(
    "/writer",
    writerRoutes(dir, () => ({ dir: join(dir, "codex-home"), claudeDir: dir, attachments: dir })),
  );
  const asked: string[] = [];
  const machines: Writers = {
    list: () => [{ name: "box", connected, needs }],
    writes: () => writes,
    whenConnected: async () => undefined,
    ask: async (_, path, schema, init) => {
      asked.push(path);
      return schema.parse(await (await app.request(path, init)).json());
    },
  };
  let chosen: string | undefined = "box";
  const background = new BackgroundWork({
    chosen: () => chosen,
    machines,
    levels: new MachineLevels(() => ({ box: level as "full" })),
    detectHere: async () => [],
  });
  const pick = (to: string | undefined) => {
    chosen = to;
  };
  return { background, asked, pick };
}

const request: WriteRequest = { cli: "claude", model: "haiku", prompt: "the chats", timeoutSeconds: 30 };

test("the machine picked writes on its own login, with no tools, and its text is cleaned", async () => {
  fakeClaude();
  vi.stubEnv("ANTHROPIC_API_KEY", "a-key");
  const text = await setup().background.write(request);
  expect(text).toContain("--tools  --strict-mcp-config");
  expect(text).toContain("--model haiku");
  expect(text).toContain("key: \n");
  expect(text).toContain("got: [31mthe chats");
});

test("never on an API key, nor logged out", async () => {
  fakeClaude("api_key");
  await expect(setup().background.write(request)).rejects.toThrow(
    new Unavailable("box uses an API key, which Meatspace doesn't run"),
  );
  fakeClaude("none");
  await expect(setup().background.write(request)).rejects.toThrow(new Unavailable("box isn't logged in"));
});

test("Admin and first run go by what the writer itself would say", async () => {
  fakeClaude("api_key");
  // No Codex login to fall back on.
  vi.stubEnv("CODEX_HOME", temp());
  const { background } = setup();
  expect(await background.readyElsewhere()).toBe(false);
  expect((await background.status()).problem).toBe("box uses an API key, which Meatspace doesn't run");
});

test("a machine that can't do it is sent nothing", async () => {
  for (const [how, why] of [
    [{ connected: false }, "box is offline"],
    [{ writes: false }, "box's client needs an update"],
    [{ connected: false, needs: "update" }, "box's client needs an update"],
    [{ level: "chat-only" }, "box needs Full access"],
    [{ level: "isolated" }, "box needs Full access"],
  ] as const) {
    const { background, asked } = setup(how);
    await expect(background.write(request)).rejects.toThrow(new Unavailable(why));
    expect(asked).toEqual([]);
  }
});

test("Meatspace's own machine does it unless another is picked", async () => {
  const { background, pick } = setup();
  pick(undefined);
  expect(background.host()).toBe("local");
  expect(background.problem()).toBeUndefined();
  expect(await background.status()).toEqual({ host: "local", machines: [{ name: "local" }, { name: "box" }] });
  expect(background.refusal("nowhere")).toBe("nowhere has no Meatspace client");
});

test("through the machine's real client, over its link", { timeout: 30_000 }, async () => {
  fakeClaude();
  const box = fakeBox();
  saveClientConfig(box.dir, { folders: [temp()], terminals: false });
  const stop = new AbortController();
  const client = run(box.dir, { log: () => undefined, signal: stop.signal });
  const machines = new Machines(temp());
  try {
    machines.set("box", box.prefix);
    const background = new BackgroundWork({
      chosen: () => "box",
      machines,
      levels: new MachineLevels(() => ({ box: "full" })),
      detectHere: async () => [],
    });
    // Asked before it's connected, it waits for that.
    expect(await background.write(request)).toContain("got: [31mthe chats");
  } finally {
    await machines.close();
    stop.abort();
    await client;
  }
});

test("a model that reads as an option isn't run", async () => {
  fakeClaude();
  await expect(setup().background.write({ ...request, model: "--dangerously" })).rejects.toThrow(Unavailable);
});
