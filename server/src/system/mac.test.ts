import { expect, test } from "vitest";
import { parsePs, parseVmStat } from "./mac";

test("reads processes from macOS's ps, paths with spaces whole", () => {
  const programs = "    1 /sbin/launchd\n  412 /Applications/Some App.app/Contents/MacOS/Some App\n";
  const commands = [
    "    1     0  12000   1:02.50 /sbin/launchd",
    "  412     1   2048 1-02:00:01.00 /Applications/Some App.app/Contents/MacOS/Some App --session-id abc",
    "",
  ].join("\n");
  const [first, app] = parsePs(programs, commands);
  expect(first).toMatchObject({ pid: 1, ppid: 0, name: "launchd", rss: 12000 * 1024, ticks: 6250 });
  expect(app).toMatchObject({ pid: 412, ppid: 1, name: "Some App", ticks: (86_400 + 7201) * 100 });
  expect(app?.args.slice(-2)).toEqual(["--session-id", "abc"]);
});

test("counts macOS's used memory as apps', wired and compressed", () => {
  const vmStat = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                3000.
Pages active:                              5000.
Pages wired down:                           200.
Pages purgeable:                             10.
Anonymous pages:                            110.
Pages occupied by compressor:                50.
`;
  expect(parseVmStat(vmStat)).toBe((100 + 200 + 50) * 16384);
  expect(() => parseVmStat("")).toThrow();
});
