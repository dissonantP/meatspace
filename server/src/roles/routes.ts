import { CreateRoleRequest, RoleId, UpdateRoleRequest } from "@meatspace/shared";
import { Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError } from "zod";
import { modesUsersOnly } from "../auth/middleware";
import { idParam, ifMatch, withBody, withEtag } from "../http";
import { BrokenRoleError, RoleExistsError, RoleNotFoundError, type RoleStore, StaleRoleError } from "./store";

/** Roles (agent templates) under /api/roles. Each response with one role has its version as ETag. */
export const roleRoutes = (roles: RoleStore) =>
  new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      if (e instanceof BrokenRoleError) return c.json({ error: e.message }, 400);
      if (e instanceof RoleNotFoundError) return c.json({ error: e.message }, 404);
      if (e instanceof RoleExistsError) return c.json({ error: e.message }, 409);
      if (e instanceof StaleRoleError) return c.json({ error: e.message }, 412);
      if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
      throw e;
    })
    .get("/", (c) => {
      const all = roles.list();
      // What their instructions say isn't for an agent that only picks one for its space.
      if (!c.get("ownOnly")) return c.json(all);
      return c.json(all.flatMap((r) => ("error" in r ? [] : [{ id: r.id, name: r.name, description: r.description }])));
    })
    .post("/", withBody(CreateRoleRequest), modesUsersOnly(), async (c) => withEtag(c, roles.create(c.var.body), 201))
    .get("/:id", (c) => {
      const id = idParam(c, RoleId, "role");
      const role = roles.get(id);
      if (!role) throw new RoleNotFoundError(`no role ${id}`);
      return withEtag(c, role);
    })
    .put(
      "/:id",
      withBody(UpdateRoleRequest),
      modesUsersOnly((c) => {
        const role = roles.get(c.req.param("id") ?? "");
        return role && "permissionMode" in role ? role.permissionMode : undefined;
      }),
      async (c) => {
        const id = idParam(c, RoleId, "role");
        const version = ifMatch(c, "role");
        return withEtag(c, roles.update(id, version, c.var.body));
      },
    )
    .put("/:id/default", (c) => {
      roles.setDefault(idParam(c, RoleId, "role"));
      return c.body(null, 204);
    })
    .delete("/:id/default", (c) => {
      roles.clearDefault(idParam(c, RoleId, "role"));
      return c.body(null, 204);
    })
    .delete("/:id", (c) => {
      roles.delete(idParam(c, RoleId, "role"), ifMatch(c, "role"));
      return c.body(null, 204);
    });
