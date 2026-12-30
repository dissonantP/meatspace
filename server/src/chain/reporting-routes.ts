import { PromptId, SetBackgroundMachine, SetPromptRequest, SummarizerSettings } from "@meatspace/shared";
import { type ErrorHandler, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { isMeatspaceHost } from "../agents/off-machine";
import { usersOnly } from "../auth/middleware";
import type { BackgroundWork } from "../background/machine";
import { withBody } from "../http";
import type { ReportingPrompts } from "./prompts";
import { RewriteRunningError, type SummaryRewrite } from "./rewrite";
import type { SummarizerSetting } from "./summarizer";

/** What Admin › Summaries & background work edits and runs. */
export type Reporting = {
  summarizer: SummarizerSetting;
  prompts: ReportingPrompts;
  rewrite: SummaryRewrite;
  background: BackgroundWork;
};

/**
 * Admin › Summaries & background work, under /api/reporting: the summarizer's settings at /summarizer, the machine that does the
 * background work at /machine, the prompts at
 * /prompts (each PUT at /prompts/:id), and Rewrite summaries at /rewrite (GET its progress, POST to
 * start it) with its estimate at /rewrite/estimate.
 */
export const reportingRoutes = ({ summarizer, prompts, rewrite, background }: Reporting) =>
  new Hono()
    .onError(errorResponses)
    .get("/summarizer", async (c) => c.json(await summarizer.get()))
    .put("/summarizer", withBody(SummarizerSettings), async (c) => c.json(await summarizer.set(c.var.body)))
    .get("/machine", async (c) => c.json(await background.status()))
    // Who is given every machine's chats is the user's to say.
    .put("/machine", usersOnly, withBody(SetBackgroundMachine), async (c) => {
      const { host } = c.var.body;
      const no = background.refusal(host);
      if (no) return c.json({ error: no }, 409);
      summarizer.pick(isMeatspaceHost(host) ? undefined : host);
      return c.json(await background.status());
    })
    .get("/prompts", (c) => c.json(prompts.list()))
    .put("/prompts/:id", withBody(SetPromptRequest), async (c) => {
      const id = PromptId.safeParse(c.req.param("id"));
      if (!id.success) throw new HTTPException(404, { message: "no such prompt" });
      return c.json(prompts.set(id.data, c.var.body.text));
    })
    .get("/rewrite/estimate", async (c) => c.json(await rewrite.estimate()))
    .get("/rewrite", (c) => c.json(rewrite.status()))
    .post("/rewrite", (c) => c.json(rewrite.start(), 202));

const errorResponses: ErrorHandler = (e, c) => {
  if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
  if (e instanceof RewriteRunningError) return c.json({ error: e.message }, 409);
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  throw e;
};
