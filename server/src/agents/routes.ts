import {
  CreateSessionRequest,
  PermissionAnswer,
  PromptRequest,
  QuestionAnswer,
  RunCommandRequest,
  type SessionEvent,
  SetEffortRequest,
  SetModelRequest,
  SetModeRequest,
} from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { ZodError, z } from "zod";
import { modesUsersOnly, usersOnly } from "../auth/middleware";
import type { Chain } from "../chain/chain";
import type { InboxStore } from "../chain/inbox";
import { withBody, withQuery } from "../http";
import type { MachineLevels } from "../machines/levels";
import { toldSession } from "../machines/told";
import { BrokenRoleError, RoleNotFoundError } from "../roles/store";
import type { SpaceStore } from "../spaces/store";
import { type AgentManager, ConflictError, HostError, NotFoundError, SessionOptionError } from "./manager";
import { callerMode } from "./modes";
import { FolderError } from "./registry";
import { RoleModelError } from "./runtime";
import { AnswerError, type StreamEvent } from "./session";

/** The response for an error from starting or using an agent session (also on an item's sessions), or undefined if it isn't one of its errors. */
export function agentError(e: Error, c: Context): Response | undefined {
  if (
    e instanceof FolderError ||
    e instanceof AnswerError ||
    e instanceof SessionOptionError ||
    e instanceof BrokenRoleError ||
    e instanceof RoleModelError
  )
    return c.json({ error: e.message }, 400);
  if (e instanceof RoleNotFoundError || e instanceof NotFoundError) return c.json({ error: e.message }, 404);
  if (e instanceof ConflictError) return c.json({ error: e.message }, 409);
  if (e instanceof HostError) return c.json({ error: e.message }, 502);
  return undefined;
}

/** Agent sessions under /api/agents. */
export const agentRoutes = (
  agents: AgentManager,
  inbox: InboxStore,
  levels: MachineLevels,
  chain?: Chain,
  spaces?: SpaceStore,
) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: "invalid request body" }, 400);
      if (e instanceof HTTPException) return e.getResponse();
      const res = agentError(e, c);
      if (res) return res;
      throw e;
    })
    .get("/sessions", (c) =>
      c.json(c.get("agentSession") ? agents.list().map((s) => toldSession(levels, s)) : agents.list()),
    )
    .post("/sessions", withBody(CreateSessionRequest), modesUsersOnly(), async (c) => {
      const { cwd, mode, role, host } = c.var.body;
      const caller = c.get("agentSession");
      // An agent's session runs in the agent's own mode, whatever its role's is.
      const asked = caller ? callerMode(agents.get(caller), spaces) : mode;
      return c.json(await agents.create(cwd, { mode: asked, roleId: role, host }), 201);
    })
    .get("/hosts", (c) => c.json(agents.hostNames()))
    // The folder browser: a folder's subfolders on the host (`?path=`), or the host's roots.
    .get("/hosts/:host/folders", withQuery(z.object({ path: z.string().optional() })), async (c) =>
      c.json(await agents.listFolders(c.req.param("host"), c.var.query.path)),
    )
    // Opens the session (loading it if needed, but not waking a sleeping one) and streams its chat. See SessionEvent.
    .get("/sessions/:id/events", (c) => sessionEvents(c, agents, c.req.param("id")))
    // Loads a sleeping session again from its transcript (a prompt or command wakes it too), or restarts a crashed one.
    .post("/sessions/:id/wake", async (c) => c.json(await agents.wake(c.req.param("id"))))
    // Puts it to sleep now, freeing its agent process, as the idle check would later.
    .post("/sessions/:id/sleep", async (c) => c.json(await agents.sleepNow(c.req.param("id"))))
    // A prompt to an agent whose host can't be reached waits in its inbox until the host is back;
    // with `queue`, so does one sent while a turn runs, until the turn ends.
    .post("/sessions/:id/prompt", withBody(PromptRequest), async (c) => {
      const { text, queue, skipBriefing } = c.var.body;
      const id = c.req.param("id");
      const waiting = chain
        ? await chain.fromUser(id, text, { queue, skipBriefing, by: c.get("agentSession") })
        : await agents.prompt(id, text, { fromUser: true, skipBriefing });
      return waiting ? c.json(waiting, 202) : c.body(null, 202);
    })
    // Ends the agent: stops its process and forgets it.
    .delete("/sessions/:id", async (c) => {
      await agents.end(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/sessions/:id/cancel", async (c) => {
      await agents.cancel(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/sessions/:id/permissions/:requestId", usersOnly, withBody(PermissionAnswer), async (c) => {
      const { optionId } = c.var.body;
      agents.answerPermission(c.req.param("id"), c.req.param("requestId"), optionId);
      return c.body(null, 204);
    })
    .post("/sessions/:id/questions/:requestId", usersOnly, withBody(QuestionAnswer), async (c) => {
      const answer = c.var.body;
      agents.answerQuestion(c.req.param("id"), c.req.param("requestId"), answer);
      return c.body(null, 204);
    })
    // The loaded session's permission mode and the modes it offers (also on the session itself).
    .get("/sessions/:id/mode", (c) => c.json(agents.modes(c.req.param("id")) ?? null))
    .put("/sessions/:id/mode", usersOnly, withBody(SetModeRequest), async (c) => {
      const { modeId } = c.var.body;
      await agents.setMode(c.req.param("id"), modeId);
      return c.body(null, 204);
    })
    .put("/sessions/:id/model", withBody(SetModelRequest), async (c) => {
      const { value } = c.var.body;
      await agents.setModel(c.req.param("id"), value);
      return c.body(null, 204);
    })
    .put("/sessions/:id/effort", withBody(SetEffortRequest), async (c) => {
      await agents.setEffort(c.req.param("id"), c.var.body.value);
      return c.body(null, 204);
    })
    // The session's inbox: entries delivered to it and waiting for it, oldest first.
    .get("/sessions/:id/inbox", (c) => {
      const id = c.req.param("id");
      if (!agents.get(id)) throw new NotFoundError(`no session ${id}`);
      return c.json(inbox.of(id));
    })
    .get("/sessions/:id/commands", (c) => c.json(agents.commands(c.req.param("id"))))
    .post("/sessions/:id/commands/:name", withBody(RunCommandRequest), async (c) => {
      const { args } = c.var.body;
      await agents.runCommand(c.req.param("id"), c.req.param("name"), args, {
        fromUser: !c.get("agentSession"),
        byAgent: !!c.get("agentSession"),
      });
      return c.body(null, 202);
    });

/**
 * Streams a session's chat over SSE, opening it first (loading it if needed, but not waking a sleeping one). See SessionEvent.
 * `also` subscribes to more events for the stream (without ids, so they don't move Last-Event-ID) and returns the function that stops them.
 */
export function sessionEvents(
  c: Context,
  agents: AgentManager,
  id: string,
  also?: (send: (event: SessionEvent) => void) => () => void,
) {
  const session = agents.get(id);
  if (!session) throw new NotFoundError(`no session ${id}`);
  // A new EventSource can't send the header, so a browser that kept the chat from before asks with `?lastEventId=`.
  const lastEventId = c.req.header("last-event-id") ?? c.req.query("lastEventId");
  return streamSSE(c, async (stream) => {
    const send = (e: StreamEvent) => void stream.writeSSE({ id: e.id, data: JSON.stringify(e.event) });
    const closed = new Promise<void>((resolve) => stream.onAbort(resolve));
    try {
      const view = await agents.view(id);
      const stop = also?.((event) => void stream.writeSSE({ data: JSON.stringify(event) }));
      try {
        const unsubscribe = view.subscribe(send, lastEventId);
        await closed;
        unsubscribe();
      } finally {
        stop?.();
      }
    } catch (e) {
      // The stream stays open, so the browser shows the error instead of reconnecting in a loop.
      const event: SessionEvent = {
        type: "session",
        session: { ...session, state: "dead", error: e instanceof Error ? e.message : String(e) },
      };
      await stream.writeSSE({ data: JSON.stringify(event) });
      await closed;
    }
  });
}
