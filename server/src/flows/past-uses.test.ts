import type { ActivityEvent, ActivityPayload, Space, Task } from "@meatspace/shared";
import { expect, test } from "vitest";
import { pastUses } from "./past-uses";

const NAMES = ["run", "slash", "fetched", "made", "scheduled", "ended", "renamed-to"];
const flows = NAMES.map((name) => ({ id: name === "renamed-to" ? "old-name" : name, name, version: "v" }));

const space = (id: string, path: string) => ({ id, settings: { folder: { kind: "auto", path } } }) as unknown as Space;

const prompt = (text: string): ActivityPayload => ({ type: "prompt", text });
/** A tool call as logged: its name on the first event, its output on a later one. */
const call = (name: string, output: string): ActivityPayload[] => [
  { type: "tool_call", toolCallId: name, name: `mcp__meatspace__${name}`, status: "pending" },
  {
    type: "tool_call",
    toolCallId: name,
    status: "completed",
    output: JSON.stringify([{ content: { text: output, type: "text" }, type: "content" }]),
  },
];
const created = (id: string) =>
  JSON.stringify({ status: 201, etag: "e", body: { id, version: "v", definition: { id } } }, null, 2);

const found = (logs: Record<string, ActivityPayload[]>, tasks: Task[] = []) =>
  pastUses({
    flows,
    spaces: [space("kitchen", "/k"), space("office", "/o"), space("twin", "/t"), space("twin2", "/t")],
    sessions: [{ id: "live", spaceId: "kitchen" }],
    tasks,
    activity: {
      sessions: () => Object.keys(logs),
      events: (id) => (logs[id] ?? []) as ActivityEvent[],
    },
  });

test("runs, /names, fetched and made workflows in a session's log count for its space", () => {
  const uses = found({
    live: [
      prompt("From the user\n\n# Workflow: run\n\nsteps"),
      prompt("/slash now"),
      ...call("get_workflow", "# Workflow: fetched\n\nsteps"),
      ...call("app_api", created("made")),
      prompt("/compact"),
      prompt("# Workflow: deleted-since"),
      prompt("/renamed-to"),
    ],
  });
  expect(uses.map((u) => `${u.spaceId}:${u.flowId}`)).toEqual(
    ["run", "slash", "fetched", "made", "old-name"].map((id) => `kitchen:${id}`),
  );
});

test("an ended session's space is its schedule's, or the one space in its folder", () => {
  const task = {
    id: "t",
    spaceId: "office",
    action: { kind: "workflow", workflow: "scheduled" },
  } as unknown as Task;
  const inFolder = (cwd: string): ActivityPayload => ({ type: "session_created", cwd });
  const uses = found(
    {
      "task-t": [
        { type: "task_run_started", trigger: "schedule" },
        { type: "task_run_ended", outcome: "ok", prompted: "by-task" },
      ],
      "by-task": [inFolder("/elsewhere"), prompt("# Workflow: run")],
      "by-folder": [inFolder("/k"), prompt("# Workflow: ended")],
      "shared-folder": [inFolder("/t"), prompt("# Workflow: ended")],
    },
    [task],
  );
  expect(uses).toEqual([
    { spaceId: "office", flowId: "scheduled" },
    { spaceId: "office", flowId: "run" },
    { spaceId: "kitchen", flowId: "ended" },
  ]);
});
