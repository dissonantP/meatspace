import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { keepStartEnv, takeStartEnv } from "./detached";

// As on a machine without systemd, whatever this one has.
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return { ...fs, existsSync: (path: string) => path !== "/run/systemd/system" && fs.existsSync(path) };
});

test.runIf(process.platform === "linux")("an installed client gets its own environment, whoever starts it", () => {
  const dir = mkdtempSync(join(tmpdir(), "client-start-"));
  const before = { ...process.env };
  try {
    Object.assign(process.env, { HOME: "/home/u", https_proxy: "http://p", PATH: "/theirs", SSH_CLIENT: "x" });
    takeStartEnv(dir);
    expect(process.env.PATH).toBe("/theirs");
    keepStartEnv(dir, { PATH: "/installed" });
    takeStartEnv(dir);
    expect(process.env).toMatchObject({ HOME: "/home/u", https_proxy: "http://p", PATH: "/installed" });
    expect(process.env.SSH_CLIENT).toBeUndefined();
  } finally {
    process.env = before;
  }
});
