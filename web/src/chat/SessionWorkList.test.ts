import type { AgentSession } from "@meatspace/shared";
import { expect, test } from "vitest";
import { currentPhase, progressText, unlisted } from "./SessionWorkList";

test("progress counts what's done, running and stalled", () => {
  expect(progressText(["done", "done", "running", "stalled"])).toBe("2 of 4 done, 1 running, 1 stalled");
  expect(progressText(["done"])).toBe("1 of 1 done");
});

test("the phase is that of the newest unfinished agent, else the last", () => {
  expect(
    currentPhase([
      { phase: "Scout", status: "done" },
      { phase: "Audit", status: "running" },
      { phase: "Gate", status: "done" },
    ]),
  ).toBe("Audit");
  expect(
    currentPhase([
      { phase: "Scout", status: "done" },
      { phase: "Gate", status: "done" },
    ]),
  ).toBe("Gate");
  expect(currentPhase([])).toBeUndefined();
});

test("a subagent the background-work list shows by its launch call isn't listed again", () => {
  const session = { backgroundWork: [{ id: "toolu_1", type: "subagent" }] } as AgentSession;
  const subs = [{ id: "a", toolUseId: "toolu_1" }, { id: "b", toolUseId: "toolu_2" }, { id: "c" }];
  expect(unlisted(subs, session).map((s) => s.id)).toEqual(["b", "c"]);
  expect(unlisted(subs, undefined)).toHaveLength(3);
});
