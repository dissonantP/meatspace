import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { Pty } from "./pty";

vi.setConfig({ testTimeout: 30_000 });
const dir = realpathSync(mkdtempSync(join(tmpdir(), "client-pty-")));
const open: Pty[] = [];
afterEach(() => {
  for (const pty of open.splice(0)) pty.kill();
});
const start = (program?: string) => {
  const pty = new Pty(dir, program);
  open.push(pty);
  let seen = "";
  const leave = pty.view((chunk) => {
    seen += Buffer.from(chunk).toString();
  });
  const sees = (text: string | RegExp) =>
    vi.waitFor(() => expect(seen).toMatch(text), { timeout: 10_000, interval: 20 });
  return { pty, leave, sees, type: (text: string) => pty.write(Buffer.from(text)), seen: () => seen };
};

test("a program has a real terminal: its folder, its size, Ctrl-C, and its end", async () => {
  const { pty, sees, type, seen } = start("exec sh");
  await type("pwd; stty size\r");
  await sees(dir);
  await sees("24 80");
  pty.resize({ cols: 101, rows: 33 });
  await vi.waitFor(async () => {
    await type("stty size\r");
    expect(seen()).toContain("33 101");
  }, 10_000);
  await type("trap 'echo STOP''PED' INT; sleep 30\r");
  await sees("sleep 30");
  await vi.waitFor(async () => {
    await type("\x03");
    expect(seen()).toContain("STOPPED");
  }, 10_000);
  await type("exit\r");
  await pty.ended;
  expect(seen()).not.toContain("meatspace-tty");
});

test("whoever opens it later sees what was there, and a full screen is drawn again", async () => {
  const { pty, sees, leave } = start(
    "echo first; trap 'echo REDRAWN' WINCH; printf '\\033[?1049h'; echo ready; while :; do sleep 0.05; done",
  );
  await sees("ready");
  leave();
  let later = "";
  pty.view((chunk) => {
    later += Buffer.from(chunk).toString();
  });
  expect(later).toContain("first");
  await vi.waitFor(() => expect(later).toContain("REDRAWN"), 5000);
});

test("ending it ends what runs in it", async () => {
  const { pty, sees } = start("echo pid=$$; exec sleep 60");
  await sees(/pid=\d+/);
  pty.kill();
  await pty.ended;
});
