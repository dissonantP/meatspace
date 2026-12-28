import { z } from "zod";

/** The format agents are asked to write their chat replies in. */
export const ReplyFormat = z.enum(["text", "markdown", "html", "openui"]);
export type ReplyFormat = z.infer<typeof ReplyFormat>;

/** How replies are drawn; "now" is the App's own look. */
export const ReplyTheme = z.enum(["now", "board", "calm", "zine", "terminal", "candy", "dials"]);
export type ReplyTheme = z.infer<typeof ReplyTheme>;

/** settings.json's `replies`, the same for every space (GET and PUT /api/settings/replies). */
export const Replies = z.object({ format: ReplyFormat.default("html"), theme: ReplyTheme.default("now") });
export type Replies = z.infer<typeof Replies>;

/** A change of either, or both. */
export const RepliesChange = z.object({ format: ReplyFormat.optional(), theme: ReplyTheme.optional() });
