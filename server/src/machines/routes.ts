import { type MachineList, SaveInstructionFileRequest, TakeSharedRequest } from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { isMeatspaceHost } from "../agents/off-machine";
import { usersOnly } from "../auth/middleware";
import { ifMatch, withBody, withEtag } from "../http";
import { instructionError } from "../instructions/routes";
import type { Machines } from "./machines";
import type { SharedSync } from "./shared-sync";

/**
 * Other machines with the Meatspace client, under /api/machines, `installer`, the script that puts it there, and each
 * machine's own instructions. The user's alone. Machines are added, changed and removed as any host is
 * (agents/host-routes.ts).
 */
export const machineRoutes = (machines: Machines, installer: string, shared?: SharedSync) => {
  /** Where instructions of its own can be written for: this machine, and those with a client. */
  const named = (name: string) => {
    if (!shared || (!isMeatspaceHost(name) && !machines.has(name)))
      throw new HTTPException(404, { message: `no machine ${name}` });
    return shared;
  };
  return new Hono()
    .onError(instructionError)
    .use(usersOnly)
    .get("/", (c) =>
      c.json({
        machines: machines.list().map((m) => {
          const state = shared?.state(m.name);
          return state ? { ...m, shared: state } : m;
        }),
        installer,
      } satisfies MachineList),
    )
    .get("/:name/instructions", (c) => {
      const name = c.req.param("name");
      return withEtag(c, named(name).own.get(name));
    })
    .put("/:name/instructions", withBody(SaveInstructionFileRequest), async (c) => {
      const name = c.req.param("name");
      const sync = named(name);
      const saved = sync.own.save(name, ifMatch(c, "file"), c.var.body.body);
      void sync.send(name);
      return withEtag(c, saved);
    })
    .post("/:name/take", withBody(TakeSharedRequest), async (c) => {
      const name = c.req.param("name");
      await named(name).send(name, c.var.body.paths);
      return c.body(null, 204);
    });
};
