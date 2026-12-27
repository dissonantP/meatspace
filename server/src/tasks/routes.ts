import { CreateTaskRequest, UpdateSpaceRequest } from "@meatspace/shared";
import { type ErrorHandler, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError, z } from "zod";
import { type Approve, commandsApproved } from "../agent-api/approval";
import { quote } from "../agents/host-exec";
import { withBody, withQuery } from "../http";
import { TaskConflictError, TaskError, TaskNotFoundError, type Tasks } from "./tasks";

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

/** Where a task runs, or undefined if it can't (its space is gone, or the folder isn't allowed). */
function folderOrGone(tasks: Tasks, spaceId: string, cwd?: string) {
  try {
    return tasks.folderOf(spaceId, cwd);
  } catch {
    return undefined;
  }
}

/**
 * The command a task request sets, if it's new or changed from `current`'s (or runs in another folder), for the user
 * to approve: as a `cd` to where it runs, then the command.
 */
function newCommand(tasks: Tasks, body: TaskBody, current?: TaskBody) {
  const { action } = body;
  if (action.kind !== "process") return undefined;
  const folder = tasks.folderOf(body.spaceId, action.cwd);
  const was = current?.action.kind === "process" ? current.action : undefined;
  if (was?.command === action.command && current && folderOrGone(tasks, current.spaceId, was.cwd) === folder)
    return undefined;
  return {
    title: `${current ? "Change" : "Save"} task “${body.name}”`,
    commands: [`cd ${quote(folder)}\n${action.command}`],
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
      const moving = tasks
        .list()
        .flatMap(({ spaceId, name, action }) =>
          spaceId === id && action.kind === "process" && !action.cwd ? [{ name, command: action.command }] : [],
        );
      if ((!folder && !host) || !moving.length) return undefined;
      const to = folder?.kind === "existing" ? folderOrGone(tasks, id, folder.path) : undefined;
      // A folder it can't have is refused by the route itself.
      if (folder?.kind === "existing" && !to) return undefined;
      return {
        title: `Move tasks ${moving.map((t) => `“${t.name}”`).join(", ")} to ${to ?? "a new folder"}`,
        commands: moving.map((t) => (to ? `cd ${quote(to)}\n${t.command}` : t.command)),
      };
    }),
  );

/**
 * Scheduled tasks under /api/tasks: list (`?space=<id>` for one space's), create,
 * get, replace, remove, and run now. A task's runs are its activity log, /api/activity/sessions/task-<id>. A shell
 * command an agent sets waits for the user's `approve`. `requestOf`: the request an agent is on, which its task is for.
 */
export const taskRoutes = (
  tasks: Tasks,
  approve: Approve,
  requestOf: (sessionId: string) => string | undefined = () => undefined,
) =>
  new Hono()
    .onError(errors)
    .get("/", withQuery(z.object({ space: z.string().optional() })), (c) => {
      const { space } = c.var.query;
      return c.json(tasks.list().filter((t) => space === undefined || t.spaceId === space));
    })
    .post(
      "/",
      withBody(CreateTaskRequest),
      commandsApproved<TaskBody, "/">(approve, (c) => newCommand(tasks, c.var.body)),
      async (c) => {
        const by = c.get("agentSession");
        return c.json(tasks.create(c.var.body, by && requestOf(by)), 201);
      },
    )
    .get("/:id", (c) => c.json(tasks.get(c.req.param("id"))))
    .put(
      "/:id",
      withBody(CreateTaskRequest),
      commandsApproved<TaskBody, "/:id">(approve, (c) => newCommand(tasks, c.var.body, tasks.get(c.req.param("id")))),
      async (c) => c.json(tasks.replace(c.req.param("id"), c.var.body)),
    )
    .delete("/:id", (c) => {
      tasks.remove(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/:id/run", (c) => {
      tasks.runNow(c.req.param("id"), { byUser: !c.get("agentSession") });
      return c.body(null, 202);
    });
