import { MachineLevel } from "@meatspace/shared";
import { Hono } from "hono";
import { z } from "zod";
import { hostOf, isMeatspaceHost } from "../agents/off-machine";
import { usersOnly } from "../auth/middleware";
import { withBody } from "../http";
import type { SpaceStore } from "../spaces/store";
import type { MachineLevels } from "./levels";

/**
 * /api/space-levels: the spaces with a level of their own (see MachineLevels), and setting one. The user's alone: it's
 * in none of the parts of the API that agents reach, and changing one asks for the user's login besides.
 */
export const spaceLevelRoutes = (levels: MachineLevels, spaces: SpaceStore) =>
  new Hono()
    .get("/", usersOnly, (c) =>
      c.json(
        spaces.list().flatMap(({ id, name, settings }) => {
          const host = hostOf(settings);
          const level = levels.ownOf({ host, spaceId: id });
          return level ? [{ spaceId: id, name, host, level }] : [];
        }),
      ),
    )
    .put("/:space", usersOnly, withBody(z.object({ level: MachineLevel.nullable() })), (c) => {
      const id = c.req.param("space");
      if (!spaces.has(id)) return c.json({ error: `no space ${id}` }, 404);
      const host = hostOf(spaces.get(id).settings);
      if (isMeatspaceHost(host))
        return c.json({ error: `${host} runs Meatspace, where every space has full access` }, 409);
      levels.setOwn({ host, spaceId: id }, c.var.body.level ?? undefined);
      return c.json({ level: c.var.body.level });
    });
