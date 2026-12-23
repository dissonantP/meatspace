import type { AgentSession } from "@meatspace/shared";
import { expect, test } from "vitest";
import { agentLabel, listedTaskIds, progressText, shortName, unlisted } from "./SessionWorkList";

test("progress counts what's done, running and stalled", () => {
  expect(progressText(["done", "done", "running", "stalled"])).toBe("2 of 4 done, 1 running, 1 stalled");
  expect(progressText(["done", "waiting"])).toBe("1 of 2 done, 1 waiting");
  expect(progressText(["done"])).toBe("1 of 1 done");
  expect(progressText(["running", "waiting"], 192)).toBe("192 of 194 done, 1 running, 1 waiting");
});

test("a subagent the background-work list shows by its launch call isn't listed again", () => {
  const session = { backgroundWork: [{ id: "toolu_1", type: "subagent" }] } as AgentSession;
  const subs = [{ id: "a", toolUseId: "toolu_1" }, { id: "b", toolUseId: "toolu_2" }, { id: "c" }];
  expect(unlisted(subs, session).map((s) => s.id)).toEqual(["b", "c"]);
  expect(unlisted(subs, undefined)).toHaveLength(3);
});

test("a workflow's long summary becomes a short name", () => {
  expect(shortName("Find, triage, evidence, audit, attack, refine and gate small bets; or re-gate")).toBe(
    "Find, triage, evidence, audit, attack,…",
  );
  expect(shortName("Find and gate bets")).toBe("Find and gate bets");
  expect(shortName("Gate bets; with more")).toBe("Gate bets");
  expect(shortName(undefined)).toBeUndefined();
});

test("an agent's label drops the phase it repeats", () => {
  expect(agentLabel("audit:Apify data Actors", "Audit")).toBe("Apify data Actors");
  expect(agentLabel("scout-1", "Scout")).toBe("scout-1");
  expect(agentLabel("x", undefined)).toBe("x");
});

test("a listed workflow's task id is left out of the background-work list", () => {
  const work = { workflows: [{ id: "a", taskId: "t1" }, { id: "b" }], subagents: [] };
  expect([...listedTaskIds(work as never)]).toEqual(["t1"]);
});
