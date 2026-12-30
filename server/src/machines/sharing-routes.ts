import {
  ApproveSharedRequest,
  KeepOwnRequest,
  MoveHookRequest,
  ReviewSharedRequest,
  type Sharing,
  TickSharedRequest,
} from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { usersOnly } from "../auth/middleware";
import { withBody, withQuery } from "../http";
import { instructionError } from "../instructions/routes";
import { ChangedItemError } from "../instructions/sharing";
import type { Machines } from "./machines";
import type { SharedSync } from "./shared-sync";

/**
 * What's shared with the other machines, under /api/sharing: the items, ticking them per machine, reviewing and
 * approving. The user's alone, reading included: what it approves runs on other machines.
 */
export const sharingRoutes = (shared: SharedSync, machines: Machines) => {
  const { sharing } = shared;
  /** A change goes out at once, to those connected. */
  const send = () => void Promise.all(machines.list().map((m) => shared.send(m.name)));
  return new Hono()
    .onError((e, c) => {
      if (e instanceof ChangedItemError) return c.json({ error: e.message }, 409);
      return instructionError(e, c);
    })
    .use(usersOnly)
    .get("/", (c) =>
      c.json({
        // With nowhere to send anything, there's nothing to show, and nothing is read.
        ...(machines.list().length ? sharing.list() : { reviewed: {}, items: [], left: [] }),
        settingsHooks: machines.list().length ? sharing.settingsHooks() : [],
        machines: machines.list().map((m) => {
          const state = shared.state(m.name);
          return {
            name: m.name,
            connected: m.connected,
            sharedInstructions: m.sharedInstructions,
            sharedCode: m.sharedCode,
            ...(state && { state }),
          };
        }),
      } satisfies Sharing),
    )
    .get("/item", withQuery(z.object({ id: z.string() })), (c) => c.json(sharing.content(c.var.query.id)))
    .post("/approve", withBody(ApproveSharedRequest), (c) => {
      sharing.approve(c.var.body.id, c.var.body.hash);
      send();
      return c.body(null, 204);
    })
    .put("/ticks", withBody(TickSharedRequest), (c) => {
      const { id, machine, on } = c.var.body;
      if (!machines.has(machine)) return c.json({ error: `no machine ${machine}` }, 404);
      sharing.tick(id, machine, on);
      send();
      return c.body(null, 204);
    })
    .put("/own", withBody(KeepOwnRequest), (c) => {
      const { id, machine, keep } = c.var.body;
      if (!machines.has(machine)) return c.json({ error: `no machine ${machine}` }, 404);
      sharing.keepOwn(id, machine, keep);
      // Taking the shared one again replaces it, as far as the client lets that be asked.
      if (keep) send();
      else void shared.send(machine, sharing.paths(id));
      return c.body(null, 204);
    })
    .post("/move", withBody(MoveHookRequest), (c) => {
      sharing.moveHook(c.var.body.id, c.var.body.name);
      send();
      return c.body(null, 204);
    })
    .put("/review", withBody(ReviewSharedRequest), (c) => {
      sharing.review(c.var.body.type, c.var.body.on);
      send();
      return c.body(null, 204);
    });
};
