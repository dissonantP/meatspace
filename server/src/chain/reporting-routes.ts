import { PromptId, SetPromptRequest, SummarizerSettings } from "@meatspace/shared";
import { type ErrorHandler, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { withBody } from "../http";
import type { ReportingPrompts } from "./prompts";
import { RewriteRunningError, type SummaryRewrite } from "./rewrite";
import type { SummarizerSetting } from "./summarizer";

/** What Admin › Reporting edits and runs. */
export type Reporting = { summarizer: SummarizerSetting; prompts: ReportingPrompts; rewrite: SummaryRewrite };

/**
 * Admin › Reporting, under /api/reporting: the summarizer's settings at /summarizer, the prompts at
 * /prompts (each PUT at /prompts/:id), and Rewrite summaries at /rewrite (GET its progress, POST to
 * start it) with its estimate at /rewrite/estimate.
 */
export const reportingRoutes = ({ summarizer, prompts, rewrite }: Reporting) =>
  new Hono()
    .onError(errorResponses)
    .get("/summarizer", async (c) => c.json(await summarizer.get()))
    .put("/summarizer", withBody(SummarizerSettings), async (c) => c.json(await summarizer.set(c.var.body)))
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
