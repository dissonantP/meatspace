import {
  AgentNotification,
  NotificationSettingsChange,
  type PushAlert,
  PushEndpoint,
  PushSubscription,
} from "@meatspace/shared";
import { type Context, type ErrorHandler, Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { ZodError, type z } from "zod";
import type { OwnOnly } from "../agent-api/own-space";
import { withBody } from "../http";
import type { Notifications } from ".";
import { deviceName } from "./device-name";
import { PushError } from "./push";
import { PushoverError } from "./pushover";

/**
 * Admin › Notifications, under /api/notifications: the settings (GET, PATCH), the push key a device
 * subscribes with (GET /push/key), the devices with push on (GET /push/devices), turning
 * push on for a device (PUT /push/devices) and off for any (DELETE /push/devices/:id), the tests (POST /pushover/test, /push/test), sending a notification (POST /send {title, body, url?}, for the spaces in the settings' `senders`, which only the user sets, or every space when its `sendMode` is all), and watching a space (GET
 * /watching/:spaceId, an event stream held open while the App shows it, so it doesn't alert).
 */
export const notificationRoutes = (
  { store, push, notifier, watching }: Notifications,
  /** The space an agent session is the agent of. */
  spaceOf: (agentSession: string) => string | undefined = () => undefined,
) =>
  new Hono()
    .onError(errorResponses)
    .get("/", (c) => c.json(store.settings()))
    .patch("/", withBody(NotificationSettingsChange), async (c) => {
      // Who may send is the user's call: an agent can't add itself.
      if (c.get("agentSession") && (c.var.body.senders || c.var.body.sendMode))
        return c.json({ error: "only the user can change which spaces may send" }, 403);
      if (c.get("agentSession") && c.var.body.chat)
        return c.json({ error: "only the user can choose which chats notify them" }, 403);
      return c.json(store.change(c.var.body, origin(c)));
    })
    .get("/push/key", (c) => c.json({ publicKey: push.publicKey }))
    .put("/push/devices", withBody(PushSubscription), async (c) => {
      store.addDevice(c.var.body, deviceName(c.req.header("user-agent")), origin(c));
      return c.body(null, 204);
    })
    .get("/push/devices", async (c) => c.json(await push.list()))
    .delete("/push/devices/:id", async (c) => {
      await push.remove(c.req.param("id"));
      return c.body(null, 204);
    })
    .post("/push/test", withBody(PushEndpoint), async (c) => {
      await push.test(c.var.body.endpoint);
      return c.body(null, 204);
    })
    .post("/send", withBody(AgentNotification), async (c) => {
      const agent = c.get("agentSession");
      const space = agent && spaceOf(agent);
      const { sendMode, senders } = store.settings();
      if (agent && !(sendMode === "all" || (sendMode === "some" && space && senders.includes(space))))
        return c.json({ error: "this space may not send notifications" }, 403);
      const own = c.get("ownOnly");
      const sent = own ? fromThere(c.var.body, own, store.appUrl) : c.var.body;
      if (!sent)
        return c.json({ error: "the url has to be a page of your own space or an outside https address" }, 403);
      await notifier.notify(sent);
      return c.body(null, 204);
    })
    .post("/pushover/test", async (c) => {
      await notifier.testPushover();
      return c.body(null, 204);
    })
    .get("/watching/:spaceId", (c) => {
      // Only the App itself: a page on a sibling site could otherwise mute a space's alerts with the cookie.
      const site = c.req.header("sec-fetch-site");
      if (site && site !== "same-origin") return c.json({ error: "only the App can watch a space" }, 403);
      return streamSSE(c, async (stream) => {
        // A comment now and then, so a connection that died without closing fails a write and ends the watch.
        const keepalive = setInterval(() => void stream.write(": keepalive\n\n"), KEEPALIVE_MS);
        await watching.watch(c.req.param("spaceId"), new Promise((resolve) => stream.onAbort(resolve)));
        clearInterval(keepalive);
      });
    });

type Notification = z.infer<typeof AgentNotification>;

/**
 * A notification of an agent with only its own space, marked with its machine. It opens that space or its Site (the
 * space without a url), or an outside https address, whose host the text then starts with; undefined for anything else.
 */
function fromThere(
  { title, body, url }: Notification,
  { spaceId, host }: OwnOnly,
  appUrl: string | undefined,
): PushAlert | undefined {
  const path = url === "/" ? `/s/${spaceId}` : url;
  if (!URL.canParse(path, "http://meatspace")) return undefined;
  const at = new URL(path, "http://meatspace");
  const marked = { title: `${host}: ${title}`, body };
  // As the browser would read it: no `..` left.
  if (at.origin === "http://meatspace") {
    const within = [`/s/${spaceId}`, `/site/${spaceId}`].some((own) => `${at.pathname}/`.startsWith(`${own}/`));
    return within ? { ...marked, url: at.pathname + at.search + at.hash } : undefined;
  }
  // Meatspace's own address written out in full isn't outside, whatever its port or a trailing dot.
  const name = (hostname: string) => hostname.replace(/\.$/, "");
  const ours = appUrl && URL.canParse(appUrl) && name(new URL(appUrl).hostname) === name(at.hostname);
  if (at.protocol !== "https:" || at.username || at.password || ours || at.href.length > PUSHOVER_URL_MAX)
    return undefined;
  // First, so nothing the agent wrote can push it out of sight.
  return { ...marked, body: `${shownHost(at.hostname)}\n${body}`, url: at.href, external: true };
}

/** A long host name by its end, which says whose it is; a notification would cut that off. */
const shownHost = (host: string) => (host.length > 60 ? `…${host.slice(-60)}` : host);

/** Pushover refuses a whole message over a longer address. */
const PUSHOVER_URL_MAX = 512;

const KEEPALIVE_MS = 30_000;

/** The App's address as the browser sees it (behind a proxy, the one the user typed). */
const origin = (c: Context) => c.req.header("origin");

const errorResponses: ErrorHandler = (e, c) => {
  if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
  if (e instanceof PushoverError) return c.json({ error: e.message }, 502);
  if (e instanceof PushError) return c.json({ error: e.message }, e.status);
  throw e;
};
