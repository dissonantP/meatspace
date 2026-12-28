import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HOME_SPACE_ID, type HostInfo, Space } from "@meatspace/shared";
import { afterEach, expect, onTestFinished, test, vi } from "vitest";
import { ActivityLog } from "./activity/log";
import { agentName, originsOf, remoteHostOf, setMeatspaceHost } from "./agents/off-machine";
import { MachineLevels } from "./machines/levels";
import { buildServer, machine, said } from "./testing/killed";

// Which machine runs Meatspace is settings.json's `runsOn`: given another id, its own machine is as before, and one
// called `local` is another machine like any other.

buildServer();
afterEach(() => setMeatspaceHost("local"));

test("a machine called `local` is another machine once Meatspace runs on one with another id", () => {
  setMeatspaceHost("hub");
  const levels = new MachineLevels(() => ({ local: "chat-only" }));
  // A record that names no host is on `local`, so its words are kept as that machine's.
  const there = { title: "what its peer chose", host: undefined };
  expect(remoteHostOf(there)).toBe("local");
  expect(originsOf([there, { host: "hub" }])).toEqual(["local"]);
  expect(agentName(there)).toBe('an agent on the machine "local"');
  expect(levels.trusted(there)).toBe(false);
  expect(levels.trustedFrom("local")).toBe(false);
  expect(levels.mayActOn(there, "hub")).toBe(false);
  // No record and no other machine named are the user, or Meatspace itself.
  expect(levels.trusted(undefined)).toBe(true);
  expect(levels.trustedFrom(undefined)).toBe(true);
  expect(levels.heardFrom(undefined)).toBe(true);
  expect(levels.ofMachine("hub")).toBe("full");
});

test("a log says which other machine its session was on, and a task's log says none", () => {
  setMeatspaceHost("hub");
  const dir = mkdtempSync(join(tmpdir(), "runs-on-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const log = new ActivityLog(dir);
  // As one on `local` is written: naming no host.
  log.record("there", { type: "session_ended" });
  log.record("here", { type: "session_ended", host: "hub" });
  log.record("task-1", { type: "error", message: "it failed" });
  expect(["there", "here", "task-1"].map((id) => log.originOf(id))).toEqual(["local", undefined, undefined]);
});

test("its own agents run and go on over a restart under another id", { timeout: 60_000 }, async () => {
  const m = await machine(false, { runsOn: "hub" });
  const first = await m.start();
  expect(await first.call("/health")).toMatchObject({ host: "hub" });
  const hosts = (await first.call("/hosts")) as HostInfo[];
  expect(hosts.map(({ name, level }) => [name, level])).toEqual([["hub", undefined]]);
  expect(Space.parse(await first.call(`/spaces/${HOME_SPACE_ID}`)).settings.host).toBe("hub");
  const { id: space, settings } = await first.createSpace("Work");
  expect(settings.host).toBe("hub");
  await first.prompt(space, "first one");
  const { id, host } = await first.idle(space);
  expect(host).toBe("hub");
  await first.stopped();
  const next = await m.start();
  await next.prompt(space, "second one");
  await vi.waitFor(() => expect(said(m, id).join()).toContain("second one"), 10_000);
});

test("a machine called `local` runs agents as another machine does", { timeout: 60_000 }, async () => {
  const m = await machine(true, { box: "local", level: "chat-only", runsOn: "hub" });
  const server = await m.start();
  const hosts = (await server.call("/hosts")) as HostInfo[];
  expect(hosts.map(({ name, level }) => [name, level])).toEqual([
    ["hub", undefined],
    ["local", "chat-only"],
  ]);
  const { id: space } = await server.createSpace("There");
  await server.prompt(space, "first one");
  const { id } = await server.idle(space);
  expect(said(m, id).join()).toContain("first one");
});
