import { z } from "zod";

/** The summarizer's settings in Admin › Summaries & background work: its model, how long a run may take, and how many run at once. */
export const SummarizerSettings = z.object({
  /** Which agent CLI writes; left out, it stays as it is. */
  cli: z.enum(["claude", "codex"]).optional(),
  model: z.string().min(1),
  codexModel: z.string().min(1).optional(),
  /** At most what a timer can wait (2^31 - 1 ms, about 24 days). */
  timeoutSeconds: z
    .number()
    .positive()
    .refine((s) => s * 1000 <= 2 ** 31 - 1, "too long for a timer (about 24 days at most)"),
  concurrency: z.number().int().positive(),
});
export type SummarizerSettings = z.infer<typeof SummarizerSettings>;

/** Which machine does Meatspace's own background work (summaries, say) with its agent CLI. */
export const BackgroundMachine = z.object({
  host: z.string(),
  /** Meatspace's own, then those with a client; `no`: why it can't be picked. */
  machines: z.array(z.object({ name: z.string(), no: z.string().optional() })),
  /** Why the one picked can't do it now. */
  problem: z.string().optional(),
});
export type BackgroundMachine = z.infer<typeof BackgroundMachine>;
export const SetBackgroundMachine = z.object({ host: z.string().min(1) });

/** The prompts Admin › Summaries & background work edits: the space summary's, the briefing's, and the report tool's description. */
export const PromptId = z.enum(["summary", "briefing", "report"]);
export type PromptId = z.infer<typeof PromptId>;

/**
 * One prompt: the editable `text` (the default's when it isn't `edited`), its default, and the
 * safety line that always goes with it and can't be edited.
 */
export const ReportingPrompt = z.object({
  id: PromptId,
  text: z.string(),
  defaultText: z.string(),
  safety: z.string(),
  edited: z.boolean(),
});
export type ReportingPrompt = z.infer<typeof ReportingPrompt>;
export const ReportingPromptList = z.array(ReportingPrompt);

/** A prompt's new text; the default's text resets it. */
export const SetPromptRequest = z.object({ text: z.string().trim().min(1, "the prompt can't be empty") });
export type SetPromptRequest = z.infer<typeof SetPromptRequest>;

/** What rewriting every space summary would take, roughly. */
export const RewriteEstimate = z.object({
  model: z.string(),
  sessions: z.number().int(),
  logLines: z.number().int(),
  calls: z.number().int(),
  tokens: z.number().int(),
});
export type RewriteEstimate = z.infer<typeof RewriteEstimate>;

/** The rewrite running now or last run: how many of its summaries (each agent's and each space's) are written, of how many, and why it stopped if it failed. */
export const RewriteStatus = z.object({
  running: z.boolean(),
  done: z.number().int(),
  total: z.number().int(),
  error: z.string().optional(),
});
export type RewriteStatus = z.infer<typeof RewriteStatus>;
