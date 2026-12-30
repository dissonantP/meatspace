import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { chatOnly } from "../machines/levels";
import { BranchSummaries } from "./summaries";

// spaceWithin: a refresh slower than the wait answers with the last summary and finishes in the background.
test("spaceWithin gives the last summary when the refresh is slow, and the refresh lands", async () => {
  let release: (t: string) => void = () => {};
  const summaries = new BranchSummaries({
    spaces: { path: () => ["Home"], children: () => [] } as never,
    agents: { list: () => [{ id: "s1", spaceId: "home", title: "a" }] } as never,
    activity: {
      last: () => 1,
      events: () => [{ pos: 1, ts: new Date().toISOString(), type: "prompt", text: "hi" }],
    } as never,
    summarize: () => new Promise<string>((r) => (release = r)),
    prompts: { get: () => ({ text: "", safety: "" }) } as never,
    inputChars: 10_000,
    levels: chatOnly(),
    dataDir: mkdtempSync(join(tmpdir(), "sw-")),
  });
  const slow = await summaries.spaceWithin("home", 20);
  expect(slow).toEqual({ text: "", fresh: false });
  release("written");
  expect(await summaries.spaceWithin("home", 1000)).toEqual({ text: "written", fresh: true });
});
