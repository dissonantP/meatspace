import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { TaskView } from "@meatspace/shared";
import { afterEach, expect, test, vi } from "vitest";
import { makeServer, stopServers, tmp, until } from "./testing/server";

// What a server started on hold leaves waiting (see ../health/on-hold.ts); ../killed.test.ts has the whole of it.

afterEach(stopServers);

const settle = () => new Promise((r) => setTimeout(r, 300));
type Server = ReturnType<typeof makeServer>;
type Dirs = Server["dirs"];
const start = (dirs: Dirs, opts: { onHold?: boolean; heldSince?: string }) =>
  makeServer(dirs, undefined, undefined, undefined, opts);
const newDirs = () => ({ config: tmp(), transcripts: tmp(), projects: tmp() });
const waitingTexts = (s: Server, id: string) => s.inbox.waiting(id).map((e) => e.text);
const delivered = (s: Server, id: string, text: string) =>
  until(() => s.inbox.of(id).some((e) => e.text === text && e.deliveredAt), `"${text}" delivered`);

test("an agent can't get past the hold with Send now, Run now or a slash command; the user can", async () => {
  const s = start(newDirs(), { onHold: true });
  const { top, task: other, lead, worker } = await s.spaceTeam();
  await s.result(worker, "message_agent", { spaceId: top.id, text: "for later" });
  const [entry] = s.inbox.waiting(lead);
  const made = await s.call("/tasks", {
    method: "POST",
    body: { name: "t", spaceId: other.id, schedule: "0 0 1 1 *", action: { kind: "process", command: "true" } },
  });
  const task = TaskView.parse(await made.json());
  const paths = [
    `/spaces/${top.id}/agent/queue/${entry?.id}/send-now`,
    `/tasks/${task.id}/run`,
    `/agents/sessions/${lead}/commands/review`,
  ];
  const reviews = async () => (await s.activityOf(lead)).filter((e) => e.type === "prompt" && e.text === "/review");
  for (const path of paths) await s.tool(worker, "app_api", { method: "POST", path: `/api${path}`, body: {} });
  await settle();
  expect(waitingTexts(s, lead)).toEqual(["for later"]);
  expect((await s.activityOf(`task-${task.id}`)) ?? []).toEqual([]);
  expect(await reviews()).toEqual([]);
  for (const path of paths) {
    expect((await s.call(path, { method: "POST", body: {} })).status).toBeLessThan(300);
    await s.idle(lead);
  }
  expect(await reviews()).toHaveLength(1);
  await delivered(s, lead, "for later");
  await until(async () => (await s.activityOf(`task-${task.id}`))?.some((e) => e.type === "task_run_ended"), "the run");
}, 30_000);

test("an agent's message for a turn that ends just then waits, and the user's queued one goes", async () => {
  const s = start(newDirs(), { onHold: true });
  const { top, lead, worker } = await s.spaceTeam();
  await s.call(`/spaces/${top.id}/agent/prompt`, { method: "POST", body: { text: "wait" } });
  await until(() => s.agents.get(lead)?.state === "running", "the turn");
  // The turn ends while the message is on its way into it, and the user's next one is queued by then.
  const steer = vi.spyOn(s.agents, "steer").mockImplementationOnce(async () => {
    await s.call(`/spaces/${top.id}/agent/prompt`, { method: "POST", body: { text: "the user's next" } });
    await s.agents.cancel(lead);
    await s.idle(lead);
    return false;
  });
  await s.result(worker, "message_agent", { spaceId: top.id, text: "right now", steer: true });
  await delivered(s, lead, "the user's next");
  await s.idle(lead);
  await settle();
  expect(steer).toHaveBeenCalledTimes(1);
  expect(waitingTexts(s, lead)).toEqual(["right now"]);
}, 30_000);

/** An agent whose turn failed for the login, on a server started on hold since. */
async function loggedOutThenHeld() {
  const dirs = newDirs();
  const first = start(dirs, {});
  const space = await first.createSpace("Work");
  const id = await first.startSpace(space);
  const file = join(dirs.transcripts, "logged-out");
  writeFileSync(file, "");
  await first.prompt(id, "the old turn");
  await until(() => first.agents.turnsWaitingForLogin().length, "the turn to fail for the login");
  await first.idle(id);
  await stopServers();
  rmSync(file);
  const heldSince = new Date().toISOString();
  const held = start(dirs, { onHold: true });
  expect(held.agents.get(id)?.loginRequired).toBe(true);
  held.agents.loginRestored("local");
  await settle();
  expect((await held.activityOf(id)).filter((e) => e.type === "turn_retry")).toEqual([]);
  expect(held.agents.get(id)?.loginRequired).toBeUndefined();
  return { dirs, id, held, heldSince };
}

test("a turn that waited for a login runs once the hold is over, not when the login is back", async () => {
  const { dirs, id, heldSince } = await loggedOutThenHeld();
  await stopServers();
  const next = start(dirs, { heldSince });
  expect(next.agents.turnsWaitingForLogin()).toEqual([id]);
  next.agents.loginRestored("local");
  await until(() => next.agents.lastMessage(id)?.includes("the old turn"), "the old turn");
  expect(next.agents.lastMessage(id)).toContain("is from before Meatspace was put on hold");
}, 30_000);

test("the user's message during the hold goes instead of the turn that waited for a login", async () => {
  const { dirs, id, held, heldSince } = await loggedOutThenHeld();
  expect(await held.ask(id, "something else")).toContain("something else");
  await stopServers();
  expect(start(dirs, { heldSince }).agents.turnsWaitingForLogin()).toEqual([]);
}, 30_000);

test.each([
  { fromLastRun: true, turn: "one from before the hold" },
  { fromLastRun: false, turn: "one from after it" },
])(
  "a resumed turn comes with a word that it's from before the hold only if it is: $turn",
  async ({ fromLastRun }) => {
    const dirs = newDirs();
    const first = start(dirs, {});
    const { lead, worker, top } = await first.spaceTeam();
    await first.ask(lead, "long ago");
    await first.idle(lead);
    await stopServers();
    const next = start(dirs, { heldSince: new Date().toISOString() });
    await next.result(worker, "message_agent", { spaceId: top.id, text: "new work" });
    await delivered(next, lead, "new work");
    await next.idle(lead);
    await next.agents.prompt(lead, "carry on", { continues: true, fromLastRun });
    await until(() => next.agents.lastMessage(lead)?.includes("carry on"), "the resumed turn");
    const told = next.agents.lastMessage(lead)?.includes("is from before Meatspace was put on hold");
    expect(told).toBe(fromLastRun);
  },
  30_000,
);
