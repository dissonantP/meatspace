import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { SOCKET, UPDATE_WAITS } from "./holder/places";
import { endProcess, HolderUpdate } from "./holder-update";

function setUp() {
  const folder = mkdtempSync(join(tmpdir(), "meatspace-update-"));
  const mark = join(folder, UPDATE_WAITS);
  const state = { busy: false, quiet: true };
  const renew = vi.fn((_since: number, end: (pid: number) => Promise<void>) =>
    state.quiet ? { lost: [{ id: "s", at: "later" }], renewed: end(1234) } : undefined,
  );
  writeFileSync(join(folder, SOCKET), "old");
  // The old one leaves its socket behind, and the new one listens a while after.
  const end = vi.fn(async (_pid: number) => void setTimeout(() => writeFileSync(join(folder, SOCKET), "new"), 200));
  const lost = vi.fn();
  const update = new HolderUpdate(folder, { renew, busy: () => state.busy, lost, end, startMs: 1000 });
  return { folder, end, mark, state, renew, lost, update };
}

test("the new version takes over once install.sh has left its mark and no agent is at anything", async () => {
  const quiet = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const { folder, end, mark, state, renew, lost, update } = setUp();
  await update.look();
  expect(renew).not.toHaveBeenCalled();

  writeFileSync(mark, "");
  utimesSync(mark, 1000, 1000);
  state.busy = true;
  await update.look();
  expect(renew).not.toHaveBeenCalled();

  state.busy = false;
  state.quiet = false;
  await update.look();
  expect(renew).toHaveBeenCalledWith(1_000_000, expect.any(Function));
  expect(existsSync(mark)).toBe(true);
  expect(lost).not.toHaveBeenCalled();

  state.quiet = true;
  await Promise.all([update.look(), update.look()]);
  expect(renew).toHaveBeenCalledTimes(2);
  expect(end.mock.calls).toEqual([[1234]]);
  expect(readFileSync(join(folder, SOCKET), "utf8")).toBe("new");
  expect(lost.mock.calls).toEqual([[{ id: "s", at: "later" }]]);
  expect(existsSync(mark)).toBe(false);
  await update.look();
  expect(renew).toHaveBeenCalledTimes(2);
  quiet.mockRestore();
});

test("a switch that fails isn't tried for ever, and the wakeups lost with it are told", async () => {
  const quiet = vi.spyOn(console, "log").mockImplementation(() => undefined);
  const { mark, renew, end, lost, update } = setUp();
  writeFileSync(mark, "");
  end.mockRejectedValueOnce(new Error("doesn't answer"));
  await expect(update.look()).rejects.toThrow("doesn't answer");
  expect(update.isSwitching).toBe(false);
  expect(lost.mock.calls).toEqual([[{ id: "s", at: "later" }]]);
  await update.look();
  expect(renew).toHaveBeenCalledTimes(1);
  quiet.mockRestore();
});

test("a process is ended, by force if it doesn't end by itself, and one that's gone is no error", async () => {
  const run = async (code: string) => {
    const child = spawn(process.execPath, ["-e", `${code}; setInterval(() => {}, 1000); console.log("up")`]);
    await once(child.stdout, "data");
    const exited = once(child, "exit");
    return { pid: child.pid as number, signal: async () => (await exited)[1] };
  };
  const willing = await run("");
  await endProcess(willing.pid);
  expect(await willing.signal()).toBe("SIGTERM");
  const unwilling = await run('process.on("SIGTERM", () => {})');
  await endProcess(unwilling.pid, 100);
  expect(await unwilling.signal()).toBe("SIGKILL");
  await endProcess(willing.pid);
  // These would be a group of processes.
  for (const pid of [0, -1, 1]) await expect(endProcess(pid)).rejects.toThrow("no process");
});
