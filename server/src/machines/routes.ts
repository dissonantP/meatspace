import {
  type MachineInfo,
  type MachineList,
  SaveInstructionFileRequest,
  TakeSharedRequest,
  TurnOnRequest,
} from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { isMeatspaceHost } from "../agents/off-machine";
import { usersOnly } from "../auth/middleware";
import { ifMatch, withBody, withEtag } from "../http";
import { instructionError } from "../instructions/routes";
import type { Machines } from "./machines";
import { CantRun, type OwnerCommand, type OwnerCommands } from "./owner-commands";
import type { SharedSync } from "./shared-sync";
import { CantUpdate, ClientUpdates } from "./update";

/** Each machine as Admin shows it: what it said, with how sharing and updates there went. */
export function machineInfos(
  machines: Pick<Machines, "list">,
  updates: Pick<ClientUpdates, "of">,
  shared?: Pick<SharedSync, "state">,
  working?: (name: string) => number,
): MachineInfo[] {
  return machines.list().map((m) => {
    const state = shared?.state(m.name);
    const update = updates.of(m);
    const atWork = working?.(m.name);
    return { ...m, ...(state && { shared: state }), ...(update && { update }), ...(atWork && { working: atWork }) };
  });
}

/**
 * Other machines with the Meatspace client, under /api/machines, `installer`, the script that puts it there, an update of
 * one by it, and each machine's own instructions; `working` counts a machine's agents at work. The user's alone. Machines are added, changed and removed as any host is
 * (agents/host-routes.ts).
 */
export const machineRoutes = (
  machines: Machines,
  installer: string,
  {
    shared,
    working,
    updates = new ClientUpdates(machines, installer),
    commands,
  }: {
    shared?: SharedSync | undefined;
    working?: (name: string) => number;
    updates?: ClientUpdates;
    /** Without it, the client's own commands can't be run from here. */
    commands?: OwnerCommands | undefined;
  } = {},
) => {
  /** Runs one of the client's own commands there, and says how it went. */
  const command = async (c: Context, name: string, what: OwnerCommand) => {
    if (!commands || !machines.has(name)) return c.json({ error: `no machine ${name}` }, 404);
    try {
      return c.json(await commands.run(name, what));
    } catch (e) {
      if (e instanceof CantRun) return c.json({ error: e.message }, 409);
      throw e;
    }
  };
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
        machines: machineInfos(machines, updates, shared, working),
        installer,
      } satisfies MachineList),
    )
    .post("/:name/update", (c) => {
      const name = c.req.param("name");
      const machine = machines.list().find((m) => m.name === name);
      if (!machine) return c.json({ error: `no machine ${name}` }, 404);
      try {
        updates.start(machine);
      } catch (e) {
        if (e instanceof CantUpdate) return c.json({ error: e.message }, 409);
        throw e;
      }
      return c.body(null, 202);
    })
    .post("/:name/turn-on", withBody(TurnOnRequest), (c) => command(c, c.req.param("name"), c.var.body.what))
    .post("/:name/take-all", (c) => command(c, c.req.param("name"), "take"))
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
