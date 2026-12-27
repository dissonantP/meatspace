import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test, vi } from "vitest";

test("a machine that answers while startup still waits for what runs the agents doesn't stop the server", async () => {
  const dir = mkdtempSync(join(tmpdir(), "meatspace-startup-"));
  const at = (name: string) => join(dir, name);
  for (const name of ["config", "claude", "projects", "no-holder"]) mkdirSync(at(name));
  // Its `false` fails at once, which is news of the machine while the server waits below.
  const hosts = { box: { client: true, prefix: ["false"] } };
  writeFileSync(join(at("config"), "settings.json"), JSON.stringify({ hosts }));
  // With nothing in its folder to run the agents, startup waits a good while for it.
  const server = spawn(
    process.execPath,
    ["--import", "tsx", join(import.meta.dirname, "main.ts"), "--agents", at("no-holder")],
    {
      env: {
        ...process.env,
        HOME: dir,
        MEATSPACE_CONFIG: at("config"),
        MEATSPACE_ADDR: `127.0.0.1:${20000 + Math.floor(Math.random() * 20000)}`,
        MEATSPACE_PROJECTS: at("projects"),
        MEATSPACE_CLAUDE_DIR: at("claude"),
        MEATSPACE_HC_SOCKET: at("no-hc"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  onTestFinished(async () => {
    if (server.exitCode === null) {
      server.kill("SIGKILL");
      await once(server, "exit");
    }
    rmSync(dir, { recursive: true, force: true });
  });
  let out = "";
  for (const from of [server.stdout, server.stderr]) from.setEncoding("utf8").on("data", (s: string) => (out += s));
  await vi.waitFor(
    () => {
      expect(server.exitCode, out).toBeNull();
      expect(out).toContain("meatspace on");
    },
    { timeout: 60_000, interval: 100 },
  );
}, 90_000);
