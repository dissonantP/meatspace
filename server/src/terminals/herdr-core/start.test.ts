import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { HerdrCoreBackend } from "./backend";
import { hcStarter } from "./start";

const dirs: string[] = [];
let core: Server | undefined;
afterEach(() => {
  core?.close();
  core = undefined;
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A home with an `hc` that runs `script`. */
function homeWith(script?: string) {
  const home = mkdtempSync(join(tmpdir(), "meatspace-hc-start-"));
  dirs.push(home);
  mkdirSync(join(home, ".local/bin"), { recursive: true });
  if (script) {
    writeFileSync(join(home, ".local/bin/hc"), `#!/bin/sh\n${script}\n`);
    chmodSync(join(home, ".local/bin/hc"), 0o755);
  }
  return home;
}

test("where hc isn't installed it says how to get it", async () => {
  await expect(hcStarter({ PATH: "" }, homeWith())()).rejects.toThrow(
    /isn't installed on the machine.*\ncurl .*install\.sh/,
  );
});

test("a start that fails says why", async () => {
  const home = homeWith(`printf '%s\\n' '{"error":{"kind":"internal","message":"no\\nroom"}}' >&2; exit 1`);
  await expect(hcStarter({ PATH: "" }, home)()).rejects.toThrow("herdr-core didn't start: no room");
});

test("a core that holds hc's output open isn't waited for", async () => {
  await hcStarter({ PATH: "/usr/bin:/bin" }, homeWith("sleep 5 &"))();
}, 3_000);

test("it's started once for all who ask, without the server's settings", async () => {
  const home = homeWith('echo "$* ${MEATSPACE_CONFIG:-clean}" >> ran');
  const start = hcStarter({ PATH: "/usr/bin:/bin", MEATSPACE_CONFIG: "/secret" }, home);
  await Promise.all([start(), start()]);
  expect(readFileSync(join(home, "ran"), "utf8")).toBe("server start clean\n");
});

test("a call that finds no core starts it and goes again", async () => {
  const socket = join(homeWith(), "hc.sock");
  let starts = 0;
  const start = async () => {
    starts++;
    core = createServer((c) =>
      c.once("data", (d) => {
        const { id } = JSON.parse(d.toString());
        c.end(`${JSON.stringify({ jsonrpc: "2.0", id, result: { terminals: [] } })}\n`);
      }),
    );
    await new Promise<void>((resolve) => core?.listen(socket, resolve));
  };
  expect(await new HerdrCoreBackend(socket, start).list()).toEqual([]);
  expect(starts).toBe(1);
});
