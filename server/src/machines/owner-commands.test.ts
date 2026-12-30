import { chmodSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MachineInfo, SharedState } from "@meatspace/shared";
import { expect, test } from "vitest";
import { CantRun, OwnerCommands } from "./owner-commands";

/** A machine whose `meatspace-client` is `script`, reached by a command of this one. */
function setup(script: string, { busy = false, prefix }: { busy?: boolean; prefix?: string[] } = {}) {
  const home = mkdtempSync(join(tmpdir(), "owner-"));
  const bin = join(home, ".local", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "meatspace-client"), `#!/bin/sh\necho "$*" >> '${home}/ran'\n${script}\n`);
  chmodSync(join(bin, "meatspace-client"), 0o755);
  const machine: MachineInfo = { name: "box", connected: true };
  let state: SharedState | undefined;
  const commands = new OwnerCommands(
    {
      list: () => [machine],
      prefixOf: () => prefix ?? ["env", `HOME=${home}`],
      keepAwake: () => {},
      tryNow: async () => {},
    },
    { state: () => state },
    () => busy,
    { run: 10_000, taken: 500 },
  );
  return {
    commands,
    machine,
    sent: () => {
      state = { at: new Date().toISOString() };
    },
    ran: () => readFileSync(join(home, "ran"), "utf8").trim().split("\n"),
  };
}

test("turning code on runs the client's own two commands, and waits for the machine to say so", async () => {
  const { commands, machine, ran } = setup("");
  const done = commands.run("box", "code");
  setTimeout(() => {
    machine.sharedCode = true;
  }, 100);
  expect(await done).toEqual({
    command: "~/.local/bin/meatspace-client shared-instructions on && ~/.local/bin/meatspace-client shared-code on",
  });
  expect(ran()).toEqual(["shared-instructions on", "shared-code on"]);
});

test("a command that fails stops there, in its own words", async () => {
  const { commands, ran } = setup("echo 'no such command' >&2; exit 1");
  expect((await commands.run("box", "code")).error).toBe("no such command");
  expect(ran()).toEqual(["shared-instructions on"]);
});

test("one that ran without the machine showing it isn't called done", async () => {
  const { commands } = setup("");
  expect((await commands.run("box", "text")).error).toContain("hasn't shown the change yet");
});

test("an SSH key limited to the client runs nothing", async () => {
  const { commands } = setup("", { prefix: ["sh", "-c", "cat >/dev/null", "-"] });
  expect((await commands.run("box", "text")).error).toContain("ended without running anything");
});

test("taking the shared versions is done once they're sent anew", async () => {
  const { commands, sent, ran } = setup("");
  const done = commands.run("box", "take");
  setTimeout(sent, 100);
  expect((await done).error).toBeUndefined();
  expect(ran()).toEqual(["shared-instructions take"]);
});

test("nothing is run beside an update", async () => {
  const { commands } = setup("", { busy: true });
  await expect(commands.run("box", "text")).rejects.toThrow(CantRun);
});
