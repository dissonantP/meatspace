import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { DEPLOY_MARK } from "../server/src/updates/updates";
// Read or run by path below: imported so that a change to one runs these (`vitest run --changed`).
import "../deploy.sh?raw";

// deploy.sh in a folder of its own: git, install.sh and sleep are stand-ins, and so is the server on the script socket.

const servers: Server[] = [];
afterEach(() => {
  for (const s of servers.splice(0)) s.close();
});

/** `answer` is what the server says each time it's asked whether it may restart; undefined for no server. */
function setUp(
  answer?: (asked: number) => { ready: boolean; working?: { name: string; doing: string }[] } | { status: number },
) {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-deploy-"));
  const config = join(dir, "config");
  const bin = join(dir, "bin");
  const log = join(dir, "log");
  for (const d of [config, bin, join(dir, "docs/tasks"), join(dir, "scripts")]) mkdirSync(d, { recursive: true });
  writeFileSync(join(config, "script-token"), "token");
  writeFileSync(log, "");
  copyFileSync(resolve(import.meta.dirname, "../deploy.sh"), join(dir, "deploy.sh"));
  const program = (path: string, body: string) => {
    writeFileSync(path, `#!/bin/bash\n${body}\n`);
    chmodSync(path, 0o755);
  };
  program(
    join(dir, "install.sh"),
    `[ "$1" != config-dir ] || { [ ! -e "${dir}/unreadable" ] || exit 1; echo "$MEATSPACE_CONFIG"; exit; }; echo "install $*" >>"${log}"; [ "$*" != "apply service" ] || echo "$MEATSPACE_AGENTS_NOW" >"${dir}/now"; [ "$*" != "apply build" ] || [ ! -e "${dir}/agents-end" ] || rm "${dir}/agents-go-on"; [ "$*" != "apply build" ] || { while [ -e "${dir}/building" ]; do /bin/sleep 0.05; done; [ ! -e "${dir}/broken" ]; }`,
  );
  program(join(dir, "scripts/publish.sh"), "true");
  // `agents-go-on`: this server can talk to what runs the agents. `versions-change`: main changes which it can talk to.
  // `agents-end`: the build turns out not to.
  mkdirSync(join(dir, "deploy"));
  program(join(dir, "deploy/agents-go-on.sh"), `[ -e "${dir}/agents-go-on" ]`);
  program(
    join(bin, "git"),
    `case $1 in fetch) ;; diff) [ ! -e "${dir}/versions-change" ] ;; *) echo "git $1" >>"${log}" ;; esac`,
  );
  program(join(bin, "sleep"), "exec /bin/sleep 0.05");
  const asks: { from?: string; until: number; keepsAgents: boolean; keepsElsewhere: boolean }[] = [];
  if (answer) {
    const server = createServer((req, res) => {
      let body = "";
      req.on("data", (d) => (body += d));
      req.on("end", () => {
        const what = `${req.method} ${req.url?.replace("/api/script/", "")}`;
        if (what === "POST restart-wait") {
          asks.push(JSON.parse(body));
          const said = answer(asks.length);
          if ("status" in said) return res.writeHead(said.status).end("no");
          return res.end(JSON.stringify({ working: [], ...said }));
        }
        writeFileSync(log, `${what}\n`, { flag: "a" });
        res.writeHead(204).end();
      });
    });
    servers.push(server.listen(join(config, "script.sock")));
  }
  const deploy = (...args: string[]) => {
    const child = spawn(join(dir, "deploy.sh"), args, {
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, MEATSPACE_CONFIG: config },
    });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => (output += d));
    const done = new Promise<number | null>((r) => child.on("close", r));
    return { done, output: () => output, stop: () => child.kill() };
  };
  const steps = () => readFileSync(log, "utf8").trim().split("\n");
  /** Whether what runs the agents was told to be replaced at once. */
  const now = () => readFileSync(join(dir, "now"), "utf8").trim();
  return { deploy, asks, steps, now, dir, config };
}
const RESTART = ["POST restarting", "install apply service", "install check smoke"];
const DEPLOY = ["git pull", "install apply build", ...RESTART];

test("it builds once no agent works, looks again after the build, then restarts", async () => {
  const s = setUp((asked) => ({ ready: asked > 2, working: asked > 2 ? [] : [{ name: "Team", doing: "a turn" }] }));
  writeFileSync(join(s.config, "publish-alert-space"), "project-space\n");
  const run = s.deploy();
  expect(await run.done, run.output()).toBe(0);
  expect(s.steps()).toEqual(DEPLOY);
  // What keeps the Update button off this install (server/src/updates).
  expect(existsSync(join(s.config, DEPLOY_MARK))).toBe(true);
  expect(run.output().match(/waiting for: Team \(a turn\)/g)).toHaveLength(1);
  expect(s.asks).toHaveLength(4);
  const minutes = ((s.asks[0]?.until ?? 0) - Date.now()) / 60_000;
  expect(minutes).toBeGreaterThan(28);
  expect(minutes).toBeLessThanOrEqual(30);
  // The limit counts from the start, not from the last time it asked.
  expect(new Set(s.asks.slice(0, 3).map((a) => a.until)).size).toBe(1);
  expect((s.asks[3]?.until ?? 0) - Date.now()).toBeLessThanOrEqual(5 * 60_000);
  expect(s.asks[0]?.from).toBe("project-space");
  // Nothing says that the agents go on.
  expect(new Set(s.asks.map((a) => a.keepsAgents))).toEqual(new Set([false]));
  // Those of other machines aren't touched by a restart here.
  expect(s.asks.map((a) => a.keepsElsewhere)).toEqual([true, true, true, true]);
});

test("agents that go on over the restart aren't waited for", async () => {
  const s = setUp(() => ({ ready: true }));
  writeFileSync(join(s.dir, "agents-go-on"), "");
  expect(await s.deploy().done).toBe(0);
  expect(s.asks.map((a) => a.keepsAgents)).toEqual([true, true]);
  expect(s.now()).toBe("");
});

test("they are if the new server may not know what runs them, in full if only the build showed it", async () => {
  const minutesLeft = (until = 0) => (until - Date.now()) / 60_000;
  // It does after all, as the build shows.
  const maybe = setUp(() => ({ ready: true }));
  for (const f of ["agents-go-on", "versions-change"]) writeFileSync(join(maybe.dir, f), "");
  expect(await maybe.deploy().done).toBe(0);
  expect(maybe.asks.map((a) => a.keepsAgents)).toEqual([false, true]);
  // What other machines run isn't here to be looked at.
  expect(maybe.asks.map((a) => a.keepsElsewhere)).toEqual([false, false]);
  expect(minutesLeft(maybe.asks[1]?.until)).toBeLessThanOrEqual(5);

  const unseen = setUp(() => ({ ready: true }));
  for (const f of ["agents-go-on", "agents-end"]) writeFileSync(join(unseen.dir, f), "");
  expect(await unseen.deploy().done).toBe(0);
  expect(unseen.asks.map((a) => a.keepsAgents)).toEqual([true, false]);
  expect(minutesLeft(unseen.asks[1]?.until)).toBeGreaterThan(28);
});

test("--now doesn't ask, and without a server there's nobody to wait for", async () => {
  const now = setUp(() => ({ ready: false }));
  expect(await now.deploy("--now").done).toBe(0);
  expect(now.asks).toEqual([]);
  expect(now.steps()).toEqual(DEPLOY);
  expect(now.now()).toBe("yes");

  const down = setUp();
  expect(await down.deploy().done).toBe(0);
  expect(down.steps()).toEqual(DEPLOY.filter((s) => !s.startsWith("POST")));
});

test("a second deploy leaves it to the one that waits, and --now takes over from it", async () => {
  const s = setUp(() => ({ ready: false }));
  const first = s.deploy();
  await expect.poll(() => s.asks.length).toBeGreaterThan(0);
  const second = s.deploy();
  expect(await second.done).toBe(0);
  expect(second.output()).toMatch(/already waiting/);
  expect(s.steps()).toEqual([""]);

  const now = s.deploy("--now");
  expect(await now.done, now.output()).toBe(0);
  expect(await first.done).toBe(143);
  // What's held back stays held for the one that took over.
  expect(s.steps()).toEqual(DEPLOY);
  expect(existsSync(join(s.config, "deploy-waiting"))).toBe(false);
});

test("--now takes over from a deploy that has already built, and a plain one then waits to do its own", async () => {
  const s = setUp((asked) => ({ ready: asked === 1 }));
  writeFileSync(join(s.dir, "building"), "");
  const first = s.deploy();
  await expect.poll(() => s.steps()).toEqual(DEPLOY.slice(0, 2));
  const plain = s.deploy();
  const now = s.deploy("--now");
  await expect.poll(() => now.output()).toMatch(/Taking over/);
  expect(plain.output()).toMatch(/follows it/);
  rmSync(join(s.dir, "building"));
  expect(await first.done).toBe(143);
  expect(await now.done, now.output()).toBe(0);
  plain.stop();
  await plain.done;
  expect(s.steps().filter((x) => RESTART.includes(x))).toEqual(RESTART);
});

test("a server that refuses the question stops the deploy, and one too old to know it doesn't", async () => {
  const refuses = setUp(() => ({ status: 400 }));
  expect(await refuses.deploy().done).toBe(1);
  expect(refuses.steps()).toEqual(["DELETE restart-wait"]);
  const old = setUp(() => ({ status: 404 }));
  expect(await old.deploy("--wait", "08").done).toBe(0);
  expect(old.asks).toHaveLength(2);
  expect(old.steps()).toEqual(DEPLOY);
});

test("settings that can't be kept stop it before anything changes", async () => {
  const s = setUp(() => ({ ready: true }));
  writeFileSync(join(s.dir, "unreadable"), "");
  expect(await s.deploy().done).toBe(1);
  expect(s.steps()).toEqual([""]);
  expect(s.asks).toEqual([]);
});

test("a failed build restarts nothing and lets the held work go on", async () => {
  const s = setUp(() => ({ ready: true }));
  writeFileSync(join(s.dir, "broken"), "");
  expect(await s.deploy().done).not.toBe(0);
  expect(s.steps()).toEqual(["git pull", "install apply build", "DELETE restart-wait"]);
});
