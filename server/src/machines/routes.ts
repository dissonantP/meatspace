import { HostId } from "@meatspace/shared";
import { type Context, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { usersOnly } from "../auth/middleware";
import { MachineNameError, type Machines, NoMachineError } from "./machines";

const nameParam = (c: Context) => {
  const name = HostId.safeParse(c.req.param("name"));
  if (!name.success) throw new HTTPException(400, { message: "invalid machine name" });
  return name.data;
};

/** Other machines with the Meatspace client, under /api/machines: list them, make a pairing code for one, remove one. All of it is the user's alone. */
export const machineRoutes = (machines: Machines) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
      if (e instanceof NoMachineError) return c.json({ error: e.message }, 404);
      if (e instanceof MachineNameError) return c.json({ error: e.message }, 409);
      throw e;
    })
    .get("/", usersOnly, (c) => c.json(machines.list()))
    .post("/:name/code", usersOnly, (c) => c.json(machines.newCode(nameParam(c)), 201))
    .delete("/:name", usersOnly, (c) => {
      machines.remove(nameParam(c));
      return c.body(null, 204);
    });
