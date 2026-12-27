import type { AgentSession, Program } from "@meatspace/shared";
import { expect, test } from "vitest";
import { AnswerError, DisconnectedError } from "./link";
import { systemReading } from "./system";

const load = { cpu: 5, cores: 8, memory: { used: 1, total: 2 } };

/** A server whose own machine is one of several: `box` with a client that answers with `answer`, `ssh` without one. */
function server(answer: () => unknown = () => load, outdated = false) {
  const spaces: Record<string, { name: string; host?: string }> = {
    there: { name: "Builder", host: "box" },
    // On a host reached by a command: its terminals' `ssh` runs on Meatspace's machine.
    commanded: { name: "Remote shell", host: "ssh" },
    here: { name: "Private" },
  };
  const sessions = [
    { id: "s1", spaceId: "there", host: "box", title: "" },
    { id: "s2", spaceId: "here", title: "" },
  ] as AgentSession[];
  const client = { load: async () => answer() as typeof load };
  return systemReading({
    work: (host) => ({ box: client, local: client, ssh: {} })[host],
    needsUpdate: () => outdated,
    sessions: () => sessions,
    space: (id) => spaces[id],
  });
}

const program = (kind: Program["kind"], name: string, spaceId?: string): Program => ({
  id: `${kind}:${name}`,
  kind,
  name,
  ...(spaceId && { spaceId }),
  processes: 1,
  cpu: 0,
  memory: 1,
});

const programs = [
  program("server", "Meatspace"),
  program("agent", "s1"),
  program("agent", "s2"),
  program("terminal", "vim", "there"),
  program("terminal", "vim", "here"),
  program("terminal", "vim", "commanded"),
];

test("names each machine's programs as Meatspace knows them, only with what's on that machine", async () => {
  const read = server(() => ({ ...load, programs }));
  const names = async (host: string) => {
    const got = await read(host, true);
    return "programs" in got && got.programs?.map((p) => [p.name, p.spaceId]);
  };
  expect(await names("box")).toEqual([
    ["Meatspace client", undefined],
    ["Builder", "there"],
    ["Agent", undefined],
    ["Builder · vim", "there"],
    ["vim", undefined],
    ["vim", undefined],
  ]);
  expect(await names("local")).toEqual([
    ["Meatspace", undefined],
    ["Builder", "there"],
    ["Private", "here"],
    ["Builder · vim", "there"],
    ["Private · vim", "here"],
    ["Remote shell · vim", "commanded"],
  ]);
});

test("says why a machine has no numbers", async () => {
  const fail = (e: Error) => () => {
    throw e;
  };
  const of = (host: string, ...args: Parameters<typeof server>) => server(...args)(host, false);
  expect(await of("ssh")).toEqual({ unavailable: "no-client" });
  expect(await of("gone")).toEqual({ unavailable: "no-client" });
  expect(await of("box", fail(new DisconnectedError("not connected")))).toEqual({ unavailable: "offline" });
  expect(await of("box", fail(new DisconnectedError("not connected")), true)).toEqual({ unavailable: "old-client" });
  expect(await of("box", fail(new AnswerError(404, "not found")))).toEqual({ unavailable: "old-client" });
  expect(await of("box", fail(new Error("nonsense")))).toEqual({ unavailable: "failed" });
  expect(await of("box")).toEqual(load);
});
