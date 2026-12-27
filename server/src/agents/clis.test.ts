import { tmpdir } from "node:os";
import type { AgentCliStatus } from "@meatspace/shared";
import { expect, test, vi } from "vitest";
import { commandSummarizer } from "../chain/summarizer";
import { backgroundCli, oneAtATime } from "./clis";

const clis = (claude: AgentCliStatus["status"], codex: AgentCliStatus["status"]) => async () =>
  [
    { id: "claude", status: claude },
    { id: "codex", status: codex },
  ] as AgentCliStatus[];

test("background work is Claude's unless chosen otherwise, or only the other CLI is ready", async () => {
  await expect(backgroundCli(clis("ready", "ready"))()).resolves.toBe("claude");
  await expect(backgroundCli(clis("ready", "ready"))("codex")).resolves.toBe("codex");
  await expect(backgroundCli(clis("not-found", "ready"))()).resolves.toBe("codex");
  await expect(backgroundCli(clis("ready", "not-logged-in"))("codex")).resolves.toBe("claude");
  await expect(backgroundCli(clis("not-found", "not-found"))()).resolves.toBe("claude");
});

const settings = {
  command: ["false"],
  model: "m",
  codexModel: "c",
  timeoutSeconds: 20,
  concurrency: 1,
  contextTokens: 9,
};

test("a run is what the CLI in charge gives, and one it refuses fails as the summarizer's", async () => {
  const echo = {
    command: [process.execPath, "-e", "console.log(process.argv.slice(1).join(' '), process.env.X)", "--"],
  };
  const run = commandSummarizer(
    () => settings,
    tmpdir(),
    async () => ({ ...echo, model: "c", env: { X: "own" } }),
  );
  await expect(run("")).resolves.toContain("c own");
  const refused = commandSummarizer(
    () => settings,
    tmpdir(),
    async () => {
      throw new Error("no ChatGPT login");
    },
  );
  await expect(refused("")).rejects.toThrow("no ChatGPT login");
});

test("never runs twice at once: who asks meanwhile shares the next run, also after one that failed", async () => {
  const runs: { done: (n: number) => void; fail: (e: Error) => void }[] = [];
  const ask = oneAtATime(() => new Promise<number>((done, fail) => void runs.push({ done, fail })));
  const first = ask();
  const later = [ask(), ask()];
  expect(runs).toHaveLength(1);
  runs[0]?.fail(new Error("no"));
  await expect(first).rejects.toThrow("no");
  await vi.waitFor(() => expect(runs).toHaveLength(2));
  runs[1]?.done(2);
  await expect(Promise.all(later)).resolves.toEqual([2, 2]);
  void ask();
  expect(runs).toHaveLength(3);
});
