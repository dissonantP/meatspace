import { z } from "zod";

/** An https address of its own (an origin): no path, no login, no wildcard. A trailing slash goes. */
export const HttpsOrigin = z
  .string()
  .trim()
  .transform((s) => s.replace(/\/$/, ""))
  .refine(
    (s) => /^https:\/\/[\w.-]+(:\d+)?$/.test(s) && URL.canParse(s) && new URL(s).origin === s,
    "not an https address on its own, like https://notes.example.com",
  );

/**
 * What the pages of a Site on another machine may do. Without `allow-same-origin` a page has an origin of its own that
 * nothing else has. Its machine says so with every page, and the App of the frame it's in.
 */
export const SITE_SANDBOX =
  "allow-scripts allow-forms allow-modals allow-downloads allow-popups allow-popups-to-escape-sandbox";
