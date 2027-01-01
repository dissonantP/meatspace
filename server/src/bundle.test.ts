import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { beforeAll, expect, test } from "vitest";
import { makeTestConfig, TEST_PASSWORD } from "./auth/testing";
// Read or run by path below: imported so that a change to one runs these (`vitest run --changed`).
import "../../deploy/run.sh?raw";

const server = resolve(import.meta.dirname, "..");

beforeAll(() => {
  execFileSync("npm", ["run", "build"], { cwd: server, stdio: "ignore" });
}, 60_000);

/** Starts the bundled server on `configDir` and waits until it listens. */
async function startBundle(
  configDir: string,
  nodeArgs: string[] = [],
): Promise<{ child: ChildProcess; base: string; output: () => string }> {
  const port = 20000 + Math.floor(Math.random() * 20000);
  const child = spawn(process.execPath, [...nodeArgs, "--enable-source-maps", join(server, "dist/main.js")], {
    env: {
      ...process.env,
      MEATSPACE_CONFIG: configDir,
      MEATSPACE_ADDR: `127.0.0.1:${port}`,
      MEATSPACE_CLAUDE_DIR: mkdtempSync(join(tmpdir(), "meatspace-claude-")),
      MEATSPACE_HC_SOCKET: join(mkdtempSync(join(tmpdir(), "meatspace-hc-")), "none"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdout = child.stdout as NonNullable<typeof child.stdout>;
  let out = "";
  stdout.setEncoding("utf8").on("data", (s: string) => {
    out += s;
  });
  child.stderr?.setEncoding("utf8").on("data", (s: string) => {
    out += s;
  });
  while (!out.includes("meatspace on")) {
    const [code] = await Promise.race([once(stdout, "data"), once(child, "exit")]);
    if (typeof code !== "string") throw new Error(`server exited with ${code}: ${out}`);
  }
  return { child, base: `http://127.0.0.1:${port}`, output: () => out };
}

// Production runs the esbuild bundle, so a dependency that breaks when bundled shows up here.
test("the bundled server starts and answers", async () => {
  const { child, base } = await startBundle(await makeTestConfig());
  try {
    // Health sits behind the login, so a 401 means the app is up and routing.
    const res = await fetch(`${base}/api/health`);
    expect(res.status).toBe(401);
  } finally {
    child.kill();
  }
}, 30_000);

// By that name earlyoom can be told to spare it (deploy/run.sh starts it so).
test.runIf(process.platform === "linux")(
  "started with a title, the server's process goes by it",
  async () => {
    expect(readFileSync(join(server, "../deploy/run.sh"), "utf8")).toContain('exec "$node" --title=meatspace ');
    const { child } = await startBundle(await makeTestConfig(), ["--title=meatspace"]);
    try {
      expect(readFileSync(`/proc/${child.pid}/comm`, "utf8")).toBe("meatspace\n");
    } finally {
      child.kill();
    }
  },
  30_000,
);

/** Every file under `dir` with its bytes, by path relative to `dir`. Not the running server's sockets, which have none. */
function snapshot(dir: string, at = dir): Record<string, string> {
  const files: Record<string, string> = {};
  for (const name of readdirSync(at)) {
    const path = join(at, name);
    // Codex's login is a link to nothing on a machine that has none.
    const stat = statSync(path, { throwIfNoEntry: false });
    if (stat?.isDirectory()) Object.assign(files, snapshot(dir, path));
    else if (stat?.isFile()) files[relative(dir, path)] = readFileSync(path, "base64");
  }
  return files;
}

// The QA flow of task 084, on the real wiring in main.ts: the item-era state at the config root
// (items, sessions, inbox, subscriptions, briefing cursors, tasks, schedule, activity logs, an old
// root spaces.json) is never read or written. Only Home is listed, nothing old is listed, the old
// task (overdue by its schedule) never runs, and every old file keeps its bytes.
test("the QA flow (084): a config from before spaces starts with only Home and ignores the old state", async () => {
  const configDir = await makeTestConfig();
  const work = mkdtempSync(join(tmpdir(), "meatspace-work-"));
  const ran = join(work, "old-task-ran");
  mkdirSync(join(configDir, "items", "alpha", "beta"), { recursive: true });
  mkdirSync(join(configDir, "log"));
  const files: Record<string, unknown> = {
    "items/alpha/item.md": "---\nid: alpha\ntitle: Alpha\nmanager: old-sess-1\n---\n",
    "items/alpha/notes.md": "# Notes\n",
    "items/alpha/beta/item.md": "---\nid: beta\ntitle: Beta\n---\n",
    "sessions.json": [
      {
        id: "old-sess-1",
        cwd: work,
        title: "Old",
        createdAt: "2026-11-20T00:00:00.000Z",
        itemId: "alpha",
        host: "local",
        asleep: true,
      },
    ],
    "inbox.json": [
      { id: "in-1", to: "old-sess-1", from: null, kind: "message", text: "x", createdAt: "2026-11-20T01:00:00.000Z" },
    ],
    "subscriptions.json": [
      {
        id: "sub-1",
        watcher: "old-sess-1",
        scope: { kind: "item", itemId: "beta" },
        delivery: { mode: "schedule", everyMinutes: 1 },
        createdAt: "2026-11-20T00:00:00.000Z",
      },
    ],
    "tasks.json": [
      {
        id: "task-1",
        name: "Old",
        schedule: "* * * * *",
        action: { kind: "process", command: `touch ${ran}`, cwd: work },
        enabled: true,
        createdAt: "2026-11-20T00:00:00.000Z",
      },
    ],
    "schedule.json": { "subscription:sub-1": 1, "task:task-1": 1 },
    "briefings.json": { "item:alpha": { pos: 1, at: "2026-11-20T00:00:00.000Z", docs: {} } },
    "spaces.json": { old: true },
    "log/old-sess-1.jsonl": '{"type":"turn"}\n',
  };
  for (const [path, body] of Object.entries(files))
    writeFileSync(join(configDir, path), typeof body === "string" ? body : JSON.stringify(body));
  const before = snapshot(configDir);
  delete before["auth.json"];

  const { child, base, output } = await startBundle(configDir);
  try {
    const login = await fetch(`${base}/api/login`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: base },
      body: JSON.stringify({ password: TEST_PASSWORD }),
    });
    const cookie = login.headers.get("set-cookie")?.split(";")[0] ?? "";
    const get = async (path: string) => (await fetch(`${base}${path}`, { headers: { cookie } })).json();
    const tree = (await get("/api/spaces")) as { id: string; children: unknown[] };
    expect([tree.id, tree.children]).toEqual(["home", []]);
    expect(await get("/api/agents/sessions")).toEqual([]);
    expect(await get("/api/subscriptions")).toEqual([]);
    expect(await get("/api/tasks")).toEqual([]);
    // The overdue old task would have run at start; give it the time it would take.
    await sleep(2000);
    expect(existsSync(ran)).toBe(false);
    expect(output()).not.toContain("old-sess-1");
    const after = snapshot(configDir);
    for (const [path, bytes] of Object.entries(before)) expect(after[path], path).toBe(bytes);
  } finally {
    child.kill();
  }
}, 30_000);
