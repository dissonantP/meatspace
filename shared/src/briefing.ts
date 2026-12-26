import { z } from "zod";

/**
 * The lines a briefing starts and ends with when it goes on top of a prompt. The nonce is random per
 * briefing, so reported content can't fake the end line.
 */
export const briefingStart = (nonce: string) => `[Meatspace briefing ${nonce}]`;
export const briefingEnd = (nonce: string) => `[End of Meatspace briefing ${nonce}]`;

const leading = /^\[Meatspace briefing ([0-9a-f]+)\]/;

/** A prompt's text with the briefing on top of it (if any) split off, as the user typed it. */
export function splitBriefing(text: string): { briefing?: string; text: string } {
  const nonce = leading.exec(text)?.[1];
  if (!nonce) return { text };
  const end = briefingEnd(nonce);
  const at = text.indexOf(`\n${end}`);
  if (at < 0) return { text };
  return { briefing: text.slice(0, at), text: text.slice(at + end.length + 1).replace(/^\n+/, "") };
}

/**
 * A prompt's text with every briefing on top of it split off (several subscriptions' briefings can
 * go on one prompt), as the user typed it.
 */
export function splitBriefings(text: string): { briefings: string[]; text: string } {
  const briefings: string[] = [];
  for (let split = splitBriefing(text); split.briefing !== undefined; split = splitBriefing(text)) {
    briefings.push(split.briefing);
    text = split.text;
  }
  return { briefings, text };
}

/**
 * A briefing's content for people: without its start line and its own end line (if it still has
 * it), which are for the agent. Lines in the reported content are kept, whatever they say.
 */
export function briefingBody(briefing: string) {
  const nonce = leading.exec(briefing)?.[1];
  const lines = briefing.split("\n").slice(nonce ? 1 : 0);
  if (nonce && lines.at(-1) === briefingEnd(nonce)) lines.pop();
  return lines.join("\n").trim();
}

/**
 * What the briefing on top of your next message to a space would cover: how many agents in its
 * subspaces changed, and how many changes they made (GET /api/spaces/:id/agent/briefing; null when
 * nothing would be attached).
 */
export const PendingBriefing = z.object({
  agents: z.number().int().positive(),
  changes: z.number().int().nonnegative(),
});
export type PendingBriefing = z.infer<typeof PendingBriefing>;

/** Where a briefing last looked: the activity log's pos and the time. */
export const BriefingCursor = z.object({ pos: z.number().int(), at: z.iso.datetime() });
export type BriefingCursor = z.infer<typeof BriefingCursor>;

/** A summary's text, when it was written, and the bookmark it covers from (null: everything so far). */
export const SummaryText = z.object({ text: z.string(), at: z.iso.datetime(), since: z.iso.datetime().nullable() });
export type SummaryText = z.infer<typeof SummaryText>;

/**
 * A space's Summary: what happened in it and its subspaces since the user's bookmark there (`since`,
 * null before they first looked). `summary` is missing when nothing is new (then `last` is the one
 * they saw last, if any), or when the summarizer failed (`error`). `cursor` is where it looked;
 * posting it to `/seen` moves the bookmark there. `description` is the space's description that
 * counts (see SpaceWithState), refreshed when a new summary is written. `updating` (asked for with
 * `?wait=false`) says a new summary is still being written and isn't in this one.
 */
export const SpaceSummary = z.object({
  description: z.string().optional(),
  since: z.iso.datetime().nullable(),
  summary: SummaryText.optional(),
  last: SummaryText.optional(),
  error: z.string().optional(),
  updating: z.boolean().optional(),
  cursor: BriefingCursor,
});
export type SpaceSummary = z.infer<typeof SpaceSummary>;

export const MarkSummarySeenRequest = z.object({ cursor: BriefingCursor });

/**
 * The briefing your next message would carry, to look at (GET /api/spaces/:id/agent/briefing/text);
 * null when it has nothing to say.
 */
export const BriefingText = z.object({ text: z.string().nullable() });
export type BriefingText = z.infer<typeof BriefingText>;
