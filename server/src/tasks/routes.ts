import { CreateTaskRequest, type TaskView, UpdateSpaceRequest } from "@meatspace/shared";
import { type Context, type ErrorHandler, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { HTTPException } from "hono/http-exception";
import { ZodError, z } from "zod";
import { type Approve, commandsApproved } from "../agent-api/approval";
import { quote } from "../agents/host-exec";
import { isMeatspaceHost, originOf } from "../agents/off-machine";
import { usersOnly } from "../auth/middleware";
import { withBody, withQuery } from "../http";
import type { MachineLevels } from "../machines/levels";
import { unheardElsewhere, WITHHELD } from "../requests/told";
import { savedFor, TaskConflictError, TaskError, TaskNotFoundError, type Tasks } from "./tasks";

type TaskBody = z.infer<typeof CreateTaskRequest>;

/** The task routes' errors as responses. */
const errors: ErrorHandler = (e, c) => {
  if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
  if (e instanceof TaskError) return c.json({ error: e.message }, 400);
  if (e instanceof TaskNotFoundError) return c.json({ error: e.message }, 404);
  if (e instanceof TaskConflictError) return c.json({ error: e.message }, 409);
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  throw e;
};

/** The task as the caller is told it: without the words of a machine whose agents aren't heard, unless it's its own. */
function toldTask(c: Context, levels: MachineLevels | undefined, task: TaskView): TaskView {
  const { fromHost, action } = task;
  if (!c.get("agentSession") || !levels || !unheardElsewhere(levels, originOf(c.get("ownOnly")), fromHost)) return task;
  const hidden =
    action.kind === "prompt"
      ? { ...action, text: WITHHELD }
      : action.kind === "process"
        ? { ...action, command: WITHHELD, cwd: undefined }
        : action;
  return { ...task, name: WITHHELD, action: hidden };
}

/** Refuses a schedule saved back as it was told with its words withheld, which would replace them. */
const keepsWords = createMiddleware<{ Variables: { body: TaskBody } }>(async (c, next) => {
  const { name, action } = c.var.body;
  const words = action.kind === "prompt" ? action.text : action.kind === "process" ? action.command : undefined;
  if (name === WITHHELD || words === WITHHELD)
    return c.json({ error: "its words are kept from you: only the user can change it, or delete it" }, 409);
  await next();
});

/** Where a command runs, or undefined if Meatspace can't tell (its space is gone, the folder isn't allowed or isn't known). */
function folderOrGone(tasks: Tasks, spaceId: string, cwd: string | undefined, machine: string) {
  try {
    return tasks.folderOf(spaceId, cwd, machine);
  } catch {
    return undefined;
  }
}

/** `command` as it's asked about: a `cd` to where it runs, if that's known, then itself. */
const shown = (command: string, folder?: string) => (folder ? `cd ${quote(folder)}\n${command}` : command);

const onMachine = (machine: string) => (isMeatspaceHost(machine) ? "" : ` on ${machine}`);

/**
 * The command a task request sets, if it's new or changed from `current`'s (or runs in another folder or on another
 * machine), for the user to approve.
 */
function newCommand(tasks: Tasks, body: TaskBody, current?: TaskView) {
  const { action } = body;
  if (action.kind !== "process") return undefined;
  const was = current?.action.kind === "process" ? current.action : undefined;
  const same = current && was?.command === action.command && was.cwd === action.cwd && current.spaceId === body.spaceId;
  if (same) return undefined;
  const machine = tasks.machineOf(body.spaceId);
  const folder = tasks.folderOf(body.spaceId, action.cwd, machine);
  if (
    current &&
    was?.command === action.command &&
    savedFor(current) === machine &&
    folder !== undefined &&
    folderOrGone(tasks, current.spaceId, was.cwd, machine) === folder
  )
    return undefined;
  return {
    title: `${current ? "Change" : "Save"} task “${body.name}”${onMachine(machine)}`,
    commands: [shown(action.command, folder)],
    machine,
  };
}

/**
 * For an agent's change to a space's folder or host (PATCH /api/spaces/:id): the tasks that run in the space's folder
 * would run somewhere else, so it's asked like a change to their commands. Goes before the spaces routes.
 */
export const spaceMovesApproved = (tasks: Tasks, approve: Approve) =>
  new Hono().onError(errors).patch(
    "/:id",
    withBody(UpdateSpaceRequest),
    commandsApproved<UpdateSpaceRequest, "/:id">(approve, (c) => {
      const { folder, host } = c.var.body.settings ?? {};
      const id = c.req.param("id");
      if (!folder && !host) return undefined;
      const machine = host ?? tasks.machineOf(id);
      // Only those saved for where the space ends up run there; the others are held.
      const moving = tasks
        .list()
        .flatMap((t) =>
          t.spaceId === id && t.action.kind === "process" && !t.action.cwd && savedFor(t) === machine
            ? [{ name: t.name, command: t.action.command }]
            : [],
        );
      if (!moving.length) return undefined;
      const to = folder?.kind === "existing" ? folderOrGone(tasks, id, folder.path, machine) : undefined;
      // A folder it can't have is refused by the route itself.
      if (folder?.kind === "existing" && !to) return undefined;
      return {
        title: `Move tasks ${moving.map((t) => `“${t.name}”`).join(", ")} to ${to ?? "a new folder"}${onMachine(machine)}`,
        commands: moving.map((t) => shown(t.command, to)),
      };
    }),
  );

/** The machine an agent's command was asked about, kept from the question to the save. */
type Approved = { Variables: { commandMachine?: string } };
const asked = <T extends { machine: string }>(c: Context, change: T | undefined) => {
  if (change) (c as Context<Approved>).set("commandMachine", change.machine);
  return change;
};
const approvedFor = (c: Context) => (c as Context<Approved>).get("commandMachine");

/**
 * Scheduled tasks under /api/tasks: list (`?space=<id>` for one space's), create,
 * get, replace, remove, and run now. A task's runs are its activity log, /api/activity/sessions/task-<id>. A shell
 * command an agent sets waits for the user's `approve`. `requestOf`: the request an agent is on, which its task is for.
 * An agent with only its own space (`ownOnly`) is listed only that space's.
 */
export const taskRoutes = (
  tasks: Tasks,
  approve: Approve,
  requestOf: (sessionId: string) => string | undefined = () => undefined,
  levels?: MachineLevels,
  /** Who on another machine an agent's session is, which what it writes into a task is kept with. */
  writerOf: (sessionId: string) => string | undefined = () => undefined,
) => {
  const told = (c: Context, task: TaskView) => toldTask(c, levels, task);
  return new Hono()
    .onError(errors)
    .get("/", withQuery(z.object({ space: z.string().optional() })), (c) => {
      const { space } = c.var.query;
      const own = c.get("ownOnly");
      const listed = tasks
        .list()
        .filter((t) => (space === undefined || t.spaceId === space) && (!own || own.has(t.spaceId)));
      return c.json(listed.map((t) => told(c, t)));
    })
    .post(
      "/",
      withBody(CreateTaskRequest),
      commandsApproved<TaskBody, "/">(approve, (c) => asked(c, newCommand(tasks, c.var.body))),
      async (c) => {
        const by = c.get("agentSession");
        const made = tasks.create(c.var.body, {
          request: by && requestOf(by),
          approvedFor: approvedFor(c),
          writer: by && writerOf(by),
          link: c.get("linkUser"),
        });
        return c.json(told(c, made), 201);
      },
    )
    .get("/:id", (c) => c.json(told(c, tasks.get(c.req.param("id")))))
    .put(
      "/:id",
      withBody(CreateTaskRequest),
      keepsWords,
      commandsApproved<TaskBody, "/:id">(approve, (c) =>
        asked(c, newCommand(tasks, c.var.body, tasks.get(c.req.param("id")))),
      ),
      async (c) => {
        const by = c.get("agentSession");
        const writer = by && writerOf(by);
        const limited = c.get("ownOnly") !== undefined;
        const id = c.req.param("id");
        const link = c.get("linkUser");
        const saved = tasks.replace(id, c.var.body, { approvedFor: approvedFor(c), writer, limited, link });
        return c.json(told(c, saved));
      },
    )
    .delete("/:id", (c) => {
      tasks.remove(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/:id/here", usersOnly, (c) => c.json(tasks.runHere(c.req.param("id"))))
    .post("/:id/stop", (c) => {
      tasks.stop(c.req.param("id"));
      return c.body(null, 202);
    })
    .post("/:id/run", (c) => {
      tasks.runNow(c.req.param("id"), { byUser: !c.get("agentSession") });
      return c.body(null, 202);
    });
};
