import {
  AttachRequest,
  MoveQueuedRequest,
  PermissionAnswer,
  PromptRequest,
  QuestionAnswer,
  SetEffortRequest,
  SetModelRequest,
  SetModeRequest,
  SpaceId,
} from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import type { AgentManager } from "../agents/manager";
import { agentError, sessionEvents } from "../agents/routes";
import { usersOnly } from "../auth/middleware";
import { idParam, withBody } from "../http";
import type { MachineLevels } from "../machines/levels";
import { toldSession } from "../machines/told";
import { SpaceAgentError, type SpaceAgents } from "./agent";
import { SpaceNotFoundError } from "./store";

const SpacePrompt = PromptRequest.pick({ text: true, skipBriefing: true, steer: true, fast: true, conversation: true });

/**
 * A space's agent under /api/spaces/:id/agent: the session (null until it has one), its `work` (workflow runs and subagents), a new
 * conversation (a fresh agent takes over), prompt (starting it if there's none, and waiting in its
 * inbox while it works), what waits there (edit and cancel), cancel, switching its mode or model to
 * one it offers (which the space keeps as its setting), restart, its chat stream (with what waits), and answers to its permission requests
 * and questions. And files attached to messages, under /:id/attachments: base64 in JSON, so the
 * 40MB limit is a 30MB file.
 */
export const spaceAgentRoutes = (spaceAgents: SpaceAgents, agents: AgentManager, levels: MachineLevels) => {
  const space = (c: Context) => idParam(c, SpaceId, "space");
  const agentId = (c: Context) => spaceAgents.mustOf(space(c)).id;
  return (
    new Hono()
      .onError((e, c) => {
        if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
        if (e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
        if (e instanceof SpaceAgentError) return c.json({ error: e.message }, 400);
        if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
        const res = agentError(e, c);
        if (res) return res;
        throw e;
      })
      .get("/:id/agent", (c) => {
        const session = spaceAgents.of(space(c));
        return c.json((session && c.get("agentSession") ? toldSession(levels, session) : session) ?? null);
      })
      .get("/:id/agent/work", async (c) => c.json(await spaceAgents.sessionWork(space(c))))
      .get("/:id/agent/work/:run", async (c) => c.json(await spaceAgents.finishedAgents(space(c), c.req.param("run"))))
      .get("/:id/agent/briefing", (c) => c.json(spaceAgents.pendingBriefing(space(c)) ?? null))
      .get("/:id/agent/briefing/text", async (c) => c.json(await spaceAgents.briefingText(space(c))))
      .post("/:id/agent/new-conversation", async (c) => c.json(await spaceAgents.newConversation(space(c))))
      .post("/:id/agent/prompt", withBody(SpacePrompt), async (c) => {
        const { text, skipBriefing, steer, fast, conversation } = c.var.body;
        // An agent can't start another space's agent in a different mode than its own: how freely agents run is the user's call.
        const caller = c.get("agentSession");
        if (caller && !spaceAgents.mayStart(space(c), caller))
          throw new HTTPException(403, {
            message: "only the user can start an agent in a different permission mode than yours",
          });
        const waiting = await spaceAgents.prompt(space(c), text, {
          skipBriefing,
          steer,
          fast,
          // Only the user talks in conversation mode.
          conversation: !caller && conversation,
          by: caller,
        });
        return waiting ? c.json(waiting, 202) : c.body(null, 202);
      })
      .post("/:id/attachments", bodyLimit({ maxSize: 40 * 1024 * 1024 }), withBody(AttachRequest), async (c) =>
        c.json(await spaceAgents.attach(space(c), c.var.body), 201),
      )
      .post("/:id/agent/cancel", async (c) => {
        await spaceAgents.cancel(space(c));
        return c.body(null, 204);
      })
      .put("/:id/agent/mode", usersOnly, withBody(SetModeRequest), async (c) => {
        spaceAgents.mustOf(space(c));
        await spaceAgents.choose(space(c), { permissionMode: c.var.body.modeId });
        return c.body(null, 204);
      })
      .put("/:id/agent/model", withBody(SetModelRequest), async (c) => {
        spaceAgents.mustOf(space(c));
        await spaceAgents.choose(space(c), { model: c.var.body.value });
        return c.body(null, 204);
      })
      .put("/:id/agent/effort", withBody(SetEffortRequest), async (c) => {
        spaceAgents.mustOf(space(c));
        await spaceAgents.choose(space(c), { effort: c.var.body.value });
        return c.body(null, 204);
      })
      .post("/:id/agent/restart", async (c) => {
        // An agent restarting itself can't do it mid-turn: it's applied once the turn ends.
        const caller = c.get("agentSession");
        if (caller && caller === spaceAgents.of(space(c))?.id) {
          spaceAgents.requestRestart(space(c));
          return c.json({ restart: "after the current turn" }, 202);
        }
        return c.json(await spaceAgents.restart(space(c)));
      })
      .get("/:id/agent/events", (c) =>
        sessionEvents(c, agents, agentId(c), (send) => spaceAgents.watchInbox(space(c), send)),
      )
      // What waits for the agent, for one that can't read the stream above.
      .get("/:id/agent/queue", (c) => c.json(spaceAgents.queueOf(space(c))))
      // What waits for the agent: edit a message's text (not for agents, who would put words in the sender's mouth), or
      // take it back out.
      .patch("/:id/agent/queue/:entry", usersOnly, withBody(SpacePrompt), async (c) => {
        const { text } = c.var.body;
        spaceAgents.editQueued(space(c), c.req.param("entry"), text);
        return c.body(null, 204);
      })
      // Delivers a waiting message into the running turn now (steering).
      .post("/:id/agent/queue/:entry/send-now", async (c) => {
        await spaceAgents.sendNow(space(c), c.req.param("entry"), !c.get("agentSession"));
        return c.body(null, 204);
      })
      .post("/:id/agent/queue/:entry/move", withBody(MoveQueuedRequest), (c) => {
        spaceAgents.moveQueued(space(c), c.req.param("entry"), c.var.body.direction);
        return c.body(null, 204);
      })
      .delete("/:id/agent/queue/:entry", (c) => {
        spaceAgents.cancelQueued(space(c), c.req.param("entry"));
        return c.body(null, 204);
      })
      .post("/:id/agent/permissions/:requestId", usersOnly, withBody(PermissionAnswer), async (c) => {
        const { optionId } = c.var.body;
        agents.answerPermission(agentId(c), c.req.param("requestId"), optionId);
        return c.body(null, 204);
      })
      .post("/:id/agent/questions/:requestId", usersOnly, withBody(QuestionAnswer), async (c) => {
        agents.answerQuestion(agentId(c), c.req.param("requestId"), c.var.body);
        return c.body(null, 204);
      })
  );
};
