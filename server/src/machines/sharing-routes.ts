import {
  ApproveSharedRequest,
  DifferencesRequest,
  HoldBackRequest,
  KeepOwnRequest,
  MoveHookRequest,
  ReviewSharedRequest,
  runsCode,
  SECRET_NAMED_SINCE,
  SendHeldRequest,
  type Sharing,
  TickSharedRequest,
} from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { HostError } from "../agents/host-error";
import { usersOnly } from "../auth/middleware";
import { type Summarizer, SummarizerError } from "../chain/summarizer";
import { withBody, withQuery } from "../http";
import { differences, review } from "../instructions/differences";
import { instructionError } from "../instructions/routes";
import { ChangedItemError } from "../instructions/sharing";
import type { Machines } from "./machines";
import type { SharedSync } from "./shared-sync";

/**
 * What's shared with the other machines, under /api/sharing: the items, ticking them per machine, reviewing and
 * approving. The user's alone, reading included: what it approves runs on other machines.
 */
export const sharingRoutes = (shared: SharedSync, machines: Machines, write?: Summarizer) => {
  const { sharing } = shared;
  /** A change goes out at once, to those connected. */
  const send = () => void Promise.all(machines.list().map((m) => shared.send(m.name)));
  /** The machines a held file would be sent to. */
  const heldTo = (path: string) => {
    const item = sharing.heldItem(path);
    const code = runsCode(item.type);
    const picked = sharing.list().items.find((i) => i.id === item.id);
    // As `Machines.shares` and `sharesCode` have it, for those away too.
    const all = machines
      .list()
      .filter((m) => m.sharedInstructions === true && (!code || m.sharedCode === true))
      .map((m) => m.name)
      .filter((name) => !picked?.off.includes(name) && !picked?.own.includes(name));
    const takes = (name: string) => (machines.releaseOf(name) ?? 0) >= SECRET_NAMED_SINCE;
    return { to: all.filter(takes), outdated: all.filter((m) => !takes(m)), waits: sharing.reviewed(item.type) };
  };
  const look = ({ machine, of }: DifferencesRequest) =>
    differences(sharing, machines, machine, "paths" in of ? of.paths : sharing.paths(of.item));
  return new Hono()
    .onError((e, c) => {
      if (e instanceof ChangedItemError) return c.json({ error: e.message }, 409);
      if (e instanceof SummarizerError || e instanceof HostError) return c.json({ error: e.message }, 502);
      return instructionError(e, c);
    })
    .use(usersOnly)
    .get("/", (c) =>
      c.json({
        // With nowhere to send anything, there's nothing to show, and nothing is read.
        ...(machines.list().length ? sharing.list() : { reviewed: {}, items: [], left: [], sentAnyway: [] }),
        settingsHooks: machines.list().length ? sharing.settingsHooks() : [],
        machines: machines.list().map((m) => {
          const state = shared.state(m.name);
          return {
            name: m.name,
            connected: m.connected,
            sharedInstructions: m.sharedInstructions,
            sharedCode: m.sharedCode,
            showsOwn: m.showsOwn,
            ...(state && { state }),
          };
        }),
      } satisfies Sharing),
    )
    .get("/item", withQuery(z.object({ id: z.string() })), (c) => c.json(sharing.content(c.var.query.id)))
    .post("/differences", withBody(DifferencesRequest), async (c) => c.json(await look(c.var.body)))
    .post("/differences/review", withBody(DifferencesRequest), async (c) => {
      if (!write) return c.json({ error: "no agent can read them here" }, 501);
      const found = await look(c.var.body);
      if (!found.files.length) return c.json({ error: "there's nothing to compare" }, 409);
      return c.json({ text: await review(write, c.var.body.machine, found) });
    })
    .get("/held", withQuery(z.object({ path: z.string() })), (c) => c.json(sharing.held(c.var.query.path)))
    .get("/held/to", withQuery(z.object({ path: z.string() })), (c) => c.json(heldTo(c.var.query.path)))
    .post("/held", withBody(SendHeldRequest), (c) => {
      sharing.sendAnyway(c.var.body.path, c.var.body.hash);
      send();
      return c.body(null, 204);
    })
    .delete("/held", withBody(HoldBackRequest), (c) => {
      sharing.holdBack(c.var.body.path);
      send();
      return c.body(null, 204);
    })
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
    .put("/own", withBody(KeepOwnRequest), async (c) => {
      const { id, machine, keep } = c.var.body;
      if (!machines.has(machine)) return c.json({ error: `no machine ${machine}` }, 404);
      if (!keep && !machines.shares(machine))
        return c.json({ error: `${machine} can't be sent to now, so its version wasn't replaced.` }, 409);
      sharing.keepOwn(id, machine, keep);
      // Taking the shared one again replaces it, as far as the client lets that be asked.
      if (keep) send();
      // Waited for: what the machine still keeps of it is read right after.
      else await shared.send(machine, sharing.paths(id));
      const error = !keep && shared.state(machine)?.error;
      if (error) return c.json({ error: `Couldn't send it to ${machine}: ${error}` }, 502);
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
