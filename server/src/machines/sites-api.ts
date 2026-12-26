import { SpaceId } from "@meatspace/shared";
import { z } from "zod";

// What the server asks a client for about the Sites of the spaces on its machine, which the client serves itself:
//
//   PUT    /sites                     all of them there are, as `SitesThere`, in place of those before
//   DELETE /sites                     there are none any more; what their handlers had to say stays
//   GET    /sites/messages?after=…    what their handlers have to say to their spaces' agents, from after the message
//                                     numbered so: at once if there's any, or once there is, or none after a while
//   DELETE /sites/messages/<id>       the server has it
//
// The client keeps both, so Sites work while the server is away.

export const SiteThere = z.object({
  space: SpaceId,
  /** The space's folder, and the site folder in it. */
  root: z.string().startsWith("/").max(4096),
  site: z.string().min(1).max(4096),
});
export type SiteThere = z.infer<typeof SiteThere>;

export const SitesThere = z.object({
  /** Signs their addresses (see ../site/address.ts). */
  key: z.string().regex(/^[0-9a-f]{64}$/),
  sites: z.array(SiteThere).max(10_000),
});
export type SitesThere = z.infer<typeof SitesThere>;

/** The longest message. */
export const MESSAGE_CHARS = 100_000;

export const SiteMessage = z.object({
  /** Its place among the machine's messages, which go up. */
  n: z.number().int(),
  id: z.uuid(),
  space: SpaceId,
  text: z.string().max(MESSAGE_CHARS),
});
export type SiteMessage = z.infer<typeof SiteMessage>;

/** The most in one answer. */
export const MESSAGES_AT_ONCE = 20;
export const SiteMessages = z.array(SiteMessage).max(MESSAGES_AT_ONCE);
/** How long the client waits for one before it answers that there's none. */
export const WAIT_MS = 50_000;
