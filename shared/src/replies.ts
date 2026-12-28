import { z } from "zod";
import { CustomTheme } from "./themes";

/** The format agents are asked to write their chat replies in. */
export const ReplyFormat = z.enum(["text", "markdown", "html", "openui"]);
export type ReplyFormat = z.infer<typeof ReplyFormat>;

/** How replies are drawn: a built-in theme's id (themes.ts) or a custom one's; "now" is the App's own look. */
export const ReplyTheme = z.string().max(40);
export type ReplyTheme = z.infer<typeof ReplyTheme>;

export const MAX_PROMPT = 4000;

/** settings.json's `replies`, the same for every space. */
export const ReplySettings = z.object({
  format: ReplyFormat.default("html"),
  theme: ReplyTheme.default("now").catch("now"),
  /** The user's own words on how replies are written, sent to agents with the format's instructions. */
  prompt: z.string().max(MAX_PROMPT).default("").catch(""),
});
export type ReplySettings = z.infer<typeof ReplySettings>;

/** GET /api/settings/replies: the settings, and the themes agents made. */
export const Replies = ReplySettings.extend({ themes: z.array(CustomTheme).default([]) });
export type Replies = z.infer<typeof Replies>;

/** A change of the format, the theme or both (PUT). The prompt has a route of its own, for the user only. */
export const RepliesChange = z.object({ format: ReplyFormat.optional(), theme: ReplyTheme.optional() });
export const PromptChange = z.object({ prompt: z.string().max(MAX_PROMPT) });
