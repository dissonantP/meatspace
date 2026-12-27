import { MachineMoveRequest, SpaceId } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { usersOnly } from "../auth/middleware";
import { idParam, withBody, withQuery } from "../http";
import type { MachineMoves } from "./machine-move";
import { BadSpaceChangeError, SpaceNotFoundError } from "./store";

const flag = z
  .enum(["true", "false"])
  .default("false")
  .transform((value) => value === "true");

/**
 * Moving a space to another machine, under /api/spaces: what it would do, starting it, and how it goes. Only for the user:
 * it copies everything in the space's folder, over the user's own SSH.
 */
export const machineMoveRoutes = (moves: MachineMoves) =>
  new Hono()
    .get(
      "/:id/machine-move",
      usersOnly,
      withQuery(z.object({ host: z.string().min(1), subspaces: flag, sharing: flag })),
      async (c) => c.json(await moves.check(idParam(c, SpaceId, "space"), c.var.query)),
    )
    .post("/:id/machine-move", usersOnly, withBody(MachineMoveRequest), (c) => {
      const id = idParam(c, SpaceId, "space");
      moves.start(id, c.var.body);
      return c.json(moves.status(id), 202);
    })
    .get("/:id/machine-move/status", usersOnly, (c) => c.json(moves.status(idParam(c, SpaceId, "space"))))
    .onError((e, c) => {
      if (e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof BadSpaceChangeError) return c.json({ error: e.message }, 409);
      throw e;
    });
