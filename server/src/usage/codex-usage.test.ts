import { tmpdir } from "node:os";
import { expect, test } from "vitest";
import { readCodexUsage } from "./codex-usage";

/** An app server that answers like Codex's. */
const fake = (reply: object) => [
  process.execPath,
  "-e",
  `require("node:readline").createInterface({ input: process.stdin }).on("line", (l) => {
    const m = JSON.parse(l);
    if (m.id === 1) console.log(JSON.stringify({ id: 1, result: {} }));
    if (m.id === 2) console.log(JSON.stringify({ id: 2, ...${JSON.stringify(reply)} }));
  });`,
];

test("Codex's windows are the plan's limits, by their length", async () => {
  const rateLimits = {
    primary: { usedPercent: 40, windowDurationMins: 300, resetsAt: 1_800_000_000 },
    secondary: { usedPercent: 100, windowDurationMins: 10_080, resetsAt: null },
  };
  await expect(readCodexUsage(tmpdir(), fake({ result: { rateLimits } }))).resolves.toEqual({
    fiveHour: { percent: 40, resetsAt: "2027-01-15T08:00:00.000Z" },
    weekly: { percent: 100 },
  });
});

test("an error from Codex is the read's", async () => {
  await expect(readCodexUsage(tmpdir(), fake({ error: { message: "not signed in" } }))).rejects.toThrow(
    "not signed in",
  );
});
