import type { TaskView } from "@meatspace/shared";
import { expect, test } from "vitest";
import { guardSchedule, type LinkSchedules, shownSchedules, told } from "./operated-schedules";

const prompt = { kind: "prompt" as const, text: "go" };
const task = (id: string, more: Partial<TaskView> = {}): TaskView => ({
  id,
  name: id,
  spaceId: "shown",
  schedule: "0 9 * * *",
  action: prompt,
  enabled: true,
  showInWhatsNew: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  running: false,
  held: false,
  orphaned: false,
  ...more,
});

const command = task("command", { action: { kind: "process", command: "true" } });
const flow = task("flow", { action: { kind: "workflow", workflow: "review" } });
const elsewhere = task("elsewhere", { spaceId: "hidden" });
const sends = task("sends", { output: { spaceId: "hidden" } });
const theirs = task("theirs", { link: "l2" });
const removed = task("removed", { link: "gone" });
const all = [task("plain"), command, flow, elsewhere, sends, theirs, removed];

const of: LinkSchedules = {
  link: "l1",
  shows: (space) => space === "shown",
  there: (link) => link !== "gone",
  get: (id) => {
    const found = all.find((t) => t.id === id);
    return found ? Response.json(found) : new Response(null, { status: 404 });
  },
};

const fields = ({ name, spaceId, schedule, action, output, enabled }: TaskView) => ({
  name,
  spaceId,
  schedule,
  action,
  output,
  enabled,
});

test("only the shown spaces' schedules are listed, and not another link's while there is one", () => {
  expect(shownSchedules(all, of).map((t) => t.id)).toEqual(["plain", "command", "flow", "sends", "removed"]);
});

test.each(["elsewhere", "theirs", "none"])("%s is neither read, stopped, run nor has its runs read", async (id) => {
  for (const guard of ["schedule", "run-schedule"] as const)
    await expect(guardSchedule(guard, of, { task: id }, undefined)).rejects.toThrow();
  await expect(guardSchedule("schedule-log", of, { log: `task-${id}` }, undefined)).rejects.toThrow();
});

test("a log that isn't a schedule's isn't read", async () => {
  await expect(guardSchedule("schedule-log", of, { log: "plain" }, undefined)).rejects.toThrow("over a link");
});

test("a prompt is made, changed and run", async () => {
  await expect(guardSchedule("new-schedule", of, {}, fields(task("new")))).resolves.toBeUndefined();
  const next = { ...fields(task("plain")), schedule: "0 10 * * *" };
  await expect(guardSchedule("change-schedule", of, { task: "plain" }, next)).resolves.toMatchObject({
    schedule: next.schedule,
  });
  await expect(guardSchedule("run-schedule", of, { task: "plain" }, undefined)).resolves.toBeUndefined();
});

test.each([command, flow, sends])("$id is neither made nor run, and only turned off", async (made) => {
  await expect(guardSchedule("new-schedule", of, {}, fields(made))).rejects.toThrow("only prompt");
  await expect(guardSchedule("run-schedule", of, { task: made.id }, undefined)).rejects.toThrow("only prompt");
  const change = (next: object) => guardSchedule("change-schedule", of, { task: made.id }, next);
  await expect(change({ ...fields(made), enabled: false })).resolves.toMatchObject({ enabled: false });
  await expect(change(fields(made))).rejects.toThrow("only prompt");
  await expect(change({ ...fields(made), enabled: false, schedule: "* * * * *" })).rejects.toThrow("only prompt");
  await expect(change({ ...fields(made), action: prompt })).rejects.toThrow();
});

test("a prompt isn't turned into a command, or sent or moved where the link doesn't show", async () => {
  const change = (next: object) =>
    guardSchedule("change-schedule", of, { task: "plain" }, { ...fields(task("plain")), ...next });
  await expect(change({ action: command.action })).rejects.toThrow("only prompt");
  await expect(change({ output: { spaceId: "hidden" } })).rejects.toThrow("only prompt");
  await expect(change({ spaceId: "hidden" })).rejects.toThrow("isn't open");
  await expect(guardSchedule("new-schedule", of, {}, { ...fields(task("n")), spaceId: "hidden" })).rejects.toThrow(
    "isn't open",
  );
});

test("what's sent back as it was shown, cleaned, stays as it is here", async () => {
  const raw = task("raw", { name: "a\u200Bb", action: { kind: "process", command: "printf '\u001b[1m'" } });
  const held = { ...of, get: () => Response.json(raw) };
  const seen = { ...fields(raw), name: "ab", action: { kind: "process", command: "printf '[1m'" }, enabled: false };
  await expect(guardSchedule("change-schedule", held, { task: "raw" }, seen)).resolves.toMatchObject({
    name: raw.name,
    action: raw.action,
    enabled: false,
  });
});

test("the other end isn't told which link or machine wrote a schedule, or what it was for", () => {
  const shown = told(task("t", { link: "l2", fromHost: "box", request: "r", machine: "box" }));
  for (const key of ["link", "fromHost", "request", "machine"]) expect(shown).not.toHaveProperty(key);
});

test("a save made from what has changed there since is refused", async () => {
  const change = (was: object) =>
    guardSchedule("change-schedule", of, { task: "plain" }, { ...fields(task("plain")), name: "mine", was });
  await expect(change(fields(task("plain")))).resolves.toMatchObject({ name: "mine" });
  const before = { ...fields(task("plain")), action: { kind: "prompt", text: "before" } };
  await expect(change(before)).rejects.toThrow("changed there");
  await expect(change({ ...fields(task("plain")), output: { spaceId: "shown" } })).rejects.toThrow("changed there");
});
