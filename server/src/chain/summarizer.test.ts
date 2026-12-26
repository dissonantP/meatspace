import { setPriority, tmpdir } from "node:os";
import { expect, test, vi } from "vitest";
import { commandSummarizer } from "./summarizer";

// Watched, not run: a test run at a low priority of its own couldn't raise its child back to 10.
vi.mock("node:os", async (original) => ({ ...(await original<typeof import("node:os")>()), setPriority: vi.fn() }));

test("the command summarizer runs at a lower CPU priority than the server, but not the lowest", async () => {
  const settings = { model: "haiku", codexModel: "c", timeoutSeconds: 20, concurrency: 1, contextTokens: 200_000 };
  const summarize = commandSummarizer(() => ({ ...settings, command: ["sh", "-c", "echo $$"] }), tmpdir());
  const pid = Number(await summarize("hi"));
  expect(setPriority).toHaveBeenCalledWith(pid, 10);
});
