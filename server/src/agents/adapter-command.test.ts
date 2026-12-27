import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { adapterCommand } from "./holder/adapters";

// By that name earlyoom can be told to spare it: every session of the CLI ends with it.
test.runIf(process.platform === "linux")(
  "the real adapter answers, as a process with its own name",
  async () => {
    const { command, args } = adapterCommand("claude");
    const adapter = spawn(command, args, { stdio: ["pipe", "pipe", "ignore"] });
    try {
      const params = { protocolVersion: 1, clientCapabilities: {} };
      adapter.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params })}\n`);
      const [answer] = await once(adapter.stdout, "data");
      expect(String(answer)).toContain('"protocolVersion":1');
      expect(readFileSync(`/proc/${adapter.pid}/comm`, "utf8")).toBe("meatspace-agent\n");
    } finally {
      adapter.kill();
    }
  },
  30_000,
);
