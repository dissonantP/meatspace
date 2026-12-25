import type { SessionWork } from "@meatspace/shared";
import { expect, test } from "vitest";
import { HostError } from "../agents/host-exec";
import { SpaceAgents } from "./agent";

const work = (description: string): SessionWork => ({
  workflows: [],
  subagents: [{ id: "1", description, status: "running" }],
});

/** Space `s`, whose agent is on `host`, where a client answers with `there`, if there's one. */
const agents = (host: string | undefined, there?: () => Promise<SessionWork>) =>
  new SpaceAgents({
    spaces: { get: () => undefined },
    agents: {
      on: () => undefined,
      ofSpace: () => ({ id: "x", host }),
      recordsOn: (name: string) => {
        if (!there) throw new HostError(`only known on ${name}`);
        return { sessionWork: there, finishedAgents: async () => [{ id: "f", label: "f", status: "done" }] };
      },
    },
    sessionWork: () => work("here"),
    finishedAgents: () => [],
  } as never);

test("what an agent delegated is asked of its own machine, and why it isn't known is said", async () => {
  expect(await agents(undefined).sessionWork("s")).toEqual(work("here"));
  const box = agents("box", async () => work("there"));
  expect(await box.sessionWork("s")).toEqual(work("there"));
  expect(await box.finishedAgents("s", "r")).toHaveLength(1);
  const away = agents("box", () => Promise.reject(new HostError("box's client isn't connected")));
  expect((await away.sessionWork("s")).unavailable).toContain("box's client isn't connected");
  expect((await agents("ssh").sessionWork("s")).unavailable).toContain("only known on ssh");
});
