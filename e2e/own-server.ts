import { type ChildProcess, spawn } from "node:child_process";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, type Page } from "@playwright/test";
import { projectsFixture } from "../playwright.config";

const root = join(import.meta.dirname, "..");

/**
 * A Meatspace server of a test's own, on `port` with a fresh config and no password, so it starts
 * in first run. Its PATH has a fake `claude` whose login is the file `loggedIn`: `claude auth
 * login` asks for a code, then makes it (and logs the host "fake", running the scripted agent, back in), and `logOut()`
 * removes it, with the agent's own `logged-out` file. `restart()` keeps the config.
 */
/** `hc`: the socket of a herdr-core that's the run's own, for one with a home of its own to have terminals. */
export function ownServer(port: number, { home = false, level = "", hc = "" } = {}) {
  const dir = join(tmpdir(), `meatspace-e2e-own-${port}`);
  rmSync(dir, { recursive: true, force: true });
  const bin = join(dir, "bin");
  const config = join(dir, "config");
  const agentDir = join(dir, "fake-agent");
  const loggedIn = join(dir, "logged-in");
  for (const d of [bin, config, agentDir, join(dir, "home"), join(dir, "run")]) mkdirSync(d, { recursive: true });
  const PATH = `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`;
  writeFileSync(
    join(bin, "claude"),
    `#!/bin/sh
case "$1 $2" in
  "--version "*) echo "2.1.0 (Claude Code)";;
  "auth status") if [ -e ${loggedIn} ]; then echo '{"loggedIn":true}'; else echo '{"loggedIn":false}'; exit 1; fi;;
  "auth login") printf "Paste code here: "; read code; touch ${loggedIn}; rm -f ${agentDir}/logged-out;;
esac
`,
  );
  chmodSync(join(bin, "claude"), 0o755);
  const fakeAgent = `exec ${root}/node_modules/.bin/tsx ${root}/server/src/agents/testing/fake-agent.ts ${agentDir}`;
  writeFileSync(
    join(config, "settings.json"),
    JSON.stringify({
      checkEveryMinutes: 0.05,
      // Its prefix gives the fake claude to whatever runs there, login terminals included.
      hosts: {
        fake: {
          command: ["sh", "-c", fakeAgent],
          prefix: ["env", `PATH=${PATH}`],
          roots: [tmpdir()],
          ...(level && { level }),
        },
      },
      summaries: { command: ["sh", "-c", "sed '1,/^Log[:,]/d'"] },
    }),
  );
  const env = {
    ...process.env,
    PATH,
    MEATSPACE_CONFIG: config,
    MEATSPACE_CLAUDE_DIR: join(dir, "claude"),
    MEATSPACE_ADDR: `127.0.0.1:${port}`,
    MEATSPACE_PROJECTS: projectsFixture,
    // A home and runtime folder of its own, for one that stands for another machine.
    ...(home && {
      HOME: join(dir, "home"),
      XDG_RUNTIME_DIR: join(dir, "run"),
      XDG_CONFIG_HOME: join(dir, "home", ".config"),
      MEATSPACE_HC_SOCKET: hc || join(dir, "no-hc.sock"),
    }),
  };
  const base = `http://127.0.0.1:${port}`;
  let server: ChildProcess | undefined;
  let log = "";
  // Login terminals live in the shared herdr-core, beside other tests' and the real app's.
  let terminals: string[] = [];

  const start = async () => {
    log = "";
    server = spawn(process.execPath, ["server/dist/main.js"], { cwd: root, env, stdio: ["ignore", "pipe", "pipe"] });
    server.stdout?.on("data", (b: Buffer) => {
      log += b.toString();
    });
    await expect
      .poll(async () => (await fetch(`${base}/api/setup`).catch(() => undefined))?.status, { timeout: 15_000 })
      .toBe(200);
  };
  const stop = async () => {
    if (!server || server.exitCode !== null) return;
    const exited = new Promise((resolve) => server?.once("exit", resolve));
    server.kill();
    await exited;
  };

  return {
    dir,
    config,
    env,
    base,
    start,
    stop,
    restart: async () => {
      await stop();
      await start();
    },
    /** Records the login terminals `page` opens, so `endTerminals` ends only those. */
    trackTerminals: (page: Page) =>
      page.on("response", async (res) => {
        if (res.request().method() === "POST" && /\/api\/agent-clis\/[^/]+\/login$/.test(res.url()) && res.ok())
          terminals.push(((await res.json()) as { id: string }).id);
      }),
    /** Whether each login terminal recorded so far has ended. */
    terminalsEnded: async (page: Page) => {
      const gone = await Promise.all(
        terminals.map(async (id) =>
          (await page.request.get(`${base}/api/terminals/${encodeURIComponent(id)}`)).status(),
        ),
      );
      return gone.every((status) => status === 404);
    },
    /** Ends the login terminals recorded, if they're still open. */
    endTerminals: async (page: Page) => {
      for (const id of terminals)
        await page.request.delete(`${base}/api/terminals/${encodeURIComponent(id)}`).catch(() => undefined);
      terminals = [];
    },
    /** The setup link the server printed, if it printed one. */
    setupLink: () => log.match(/first run: open (\S+)/)?.[1],
    logIn: () => {
      writeFileSync(loggedIn, "");
      rmSync(join(agentDir, "logged-out"), { force: true });
    },
    logOut: () => {
      rmSync(loggedIn, { force: true });
      writeFileSync(join(agentDir, "logged-out"), "");
    },
  };
}
