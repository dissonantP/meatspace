import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
// Read or run by path below: imported so that a change to one runs these (`vitest run --changed`).
import "./update.ts?raw";

// The updater against a throwaway checkout, a stand-in for the server's script socket, and an install.sh that does
// what the new version's VERSION file says.

const program = join(import.meta.dirname, "update.ts");
const INSTALL = `#!/usr/bin/env bash
cd "$(dirname "$0")"
read -r version <VERSION
if [[ $2 == build ]]; then
  [[ $version != unbuildable ]] || { echo "no such module"; exit 1; }
  mkdir -p server/dist web/dist && cp VERSION server/dist/ && cp VERSION web/dist/
else
  cp server/dist/VERSION "$CONFIG/serving"
fi
`;

let server: Server | undefined;
afterEach(() => void server?.close());

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd, encoding: "utf8" });

function commit(repo: string, version: string) {
  writeFileSync(join(repo, "VERSION"), `${version}\n`);
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", version);
  return git(repo, "rev-parse", "HEAD").trim();
}

/** `restartWait`: how many times the server is too busy to answer. */
async function update(version: string, { busy = 0 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "upd-"));
  const [root, config, bin] = [join(dir, "app"), join(dir, "c"), join(dir, "bin")];
  for (const made of [root, join(config, "update"), bin, join(root, "node_modules")])
    mkdirSync(made, { recursive: true });
  git(root, "init", "-q", "-b", "main");
  writeFileSync(join(root, ".gitignore"), "node_modules/\nserver/\nweb/\n.update/\n");
  writeFileSync(join(root, "install.sh"), INSTALL);
  mkdirSync(join(root, "deploy"));
  writeFileSync(join(root, "deploy/agents-go-on.sh"), "#!/bin/sh\n");
  for (const script of ["install.sh", "deploy/agents-go-on.sh"]) chmodSync(join(root, script), 0o755);
  const from = commit(root, "old");
  execFileSync(join(root, "install.sh"), ["apply", "build"]);
  execFileSync(join(root, "install.sh"), ["apply", "service"], { env: { ...process.env, CONFIG: config } });
  const target = commit(root, version);
  git(root, "reset", "-q", "--hard", from);
  writeFileSync(join(bin, "systemctl"), "#!/bin/sh\n", { mode: 0o755 });
  writeFileSync(join(config, "script-token"), "token");
  writeFileSync(join(config, "update/status.json"), JSON.stringify({ startedAt: "now" }));
  let asked = 0;
  server = createServer((req, res) => {
    const serving = readFileSync(join(config, "serving"), "utf8").trim();
    if (req.url === "/api/script/restart-wait" && req.method === "POST") {
      if (asked++ < busy) return void req.socket.destroy();
      return void res.end(JSON.stringify({ ready: true }));
    }
    // A version that "crashes" never answers.
    if (serving === "crashes") return void req.socket.destroy();
    const sha = serving === "old" ? from : target;
    res.end(JSON.stringify({ bootId: serving, commit: sha }));
  });
  await new Promise<void>((listening) => server?.listen(join(config, "script.sock"), listening));
  const child = spawn(process.execPath, [program, root, config, target, "0.02"], {
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, CONFIG: config, XDG_RUNTIME_DIR: dir },
    stdio: "ignore",
  });
  await new Promise((ended) => child.on("close", ended));
  return {
    status: JSON.parse(readFileSync(join(config, "update/status.json"), "utf8")),
    asked,
    head: git(root, "rev-parse", "HEAD").trim(),
    built: readFileSync(join(root, "server/dist/VERSION"), "utf8").trim(),
    staged: existsSync(join(root, ".update/next")),
    from,
    target,
  };
}

test("builds, swaps and restarts, asking again while the server is too busy to answer", async () => {
  const { status, asked, head, built, target, staged } = await update("new", { busy: 2 });
  expect(status).toMatchObject({ state: "done" });
  expect(asked).toBe(3);
  expect([head, built, staged]).toEqual([target, "new", false]);
}, 60_000);

test("a failed build leaves what runs, and says what the build said", async () => {
  const { status, head, built, from } = await update("unbuildable");
  expect(status).toMatchObject({ state: "failed", error: "Building the new version failed.", from });
  expect(status.output).toContain("no such module");
  expect([head, built]).toEqual([from, "old"]);
}, 60_000);

test("a new version that doesn't come up is replaced by the old one", async () => {
  const { status, head, built, from } = await update("crashes");
  expect(status.state).toBe("failed");
  expect(status.error).toContain("The version before is running again.");
  expect([head, built]).toEqual([from, "old"]);
}, 60_000);
