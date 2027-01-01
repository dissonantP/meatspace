import { ADD_ACCOUNT_TERMINAL, CreateTerminalRequest, RenameTerminalRequest } from "@meatspace/shared";
import { Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { ZodError, z } from "zod";
import { HostError } from "../agents/host-exec";
import { hostOf, isMeatspaceHost } from "../agents/off-machine";
import { FolderError } from "../agents/registry";
import type { HostWork } from "../hosts/work";
import { withBody, withQuery } from "../http";
import type { SpaceFolders } from "../spaces/folders";
import { SpaceNotFoundError, type SpaceStore } from "../spaces/store";
import { type SpawnOptions, type TerminalBackend, TerminalRequestError, TerminalsUnavailableError } from "./backend";

/** What a terminal on another host needs from the hosts (the agent manager has them). */
export type TerminalHosts = {
  /** `path` as a folder on `host`, if it's allowed there (else FolderError). */
  resolveFolder(path: string, host: string): string;
  /** What Meatspace can do on `host`, else FolderError saying `unless` can't happen. */
  work(host: string, unless: string): HostWork;
};

/**
 * Shells under /api/terminals, each in a space: list (`?space=<id>` for one space's), start, get,
 * rename (PATCH) and end one. A new one starts in its space's folder (an Auto folder is made first
 * if needed) unless given another. A space on another host gets its shell there. The live stream is a WebSocket at /api/terminals/:id/stream (socket.ts).
 */
export const terminalRoutes = (
  backend: TerminalBackend,
  spaces: SpaceStore,
  folders: SpaceFolders,
  hosts: TerminalHosts,
  /** The other machines whose terminals the agent `session` is given: its own, if that has full access. */
  othersFor: (session: string) => string[] = () => [],
) => {
  const spaceHost = (spaceId: string) => hostOf(spaces.get(spaceId).settings);
  /** The folder the space's shells start in unless given another: its own, made first if it's Auto. */
  const startFolder = async (spaceId: string) => folders.agentFolder(spaceId);

  /** Where and how the space's new shell starts. */
  async function shellFor(spaceId: string, cwd?: string): Promise<Omit<SpawnOptions, "spaceId" | "name">> {
    const held = spaces.held(spaceId);
    if (held) throw new TerminalRequestError(held);
    const host = spaceHost(spaceId);
    if (isMeatspaceHost(host)) return { cwd: cwd ?? (await startFolder(spaceId)) };
    const work = hosts.work(host, "terminals can't be opened there");
    const folder = cwd ? hosts.resolveFolder(cwd, host) : await startFolder(spaceId);
    return work.shell(folder);
  }

  /** The terminal in which the user logs an account in is theirs alone to rename or end. */
  const theirs = createMiddleware(async (c, next) => {
    if (c.get("agentSession") && (await backend.get(c.req.param("id") as string))?.name === ADD_ACCOUNT_TERMINAL)
      return c.json({ error: "only the user can do this" }, 403);
    await next();
  });

  return new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      // A space folder that can't be used (gone, or on a host out of reach).
      if (e instanceof TerminalRequestError || e instanceof FolderError) return c.json({ error: e.message }, 400);
      if (e instanceof HostError || e instanceof TerminalsUnavailableError) return c.json({ error: e.message }, 503);
      if (e instanceof SpaceNotFoundError) return c.json({ error: e.message }, 404);
      // herdr-core isn't running (its socket is missing or refuses).
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT" || code === "ECONNREFUSED")
        return c.json(
          { error: "Terminals are unavailable: herdr-core isn't running. Start it with `hc server start`." },
          503,
        );
      throw e;
    })
    .get("/", withQuery(z.object({ space: z.string().optional() })), async (c) => {
      const { space } = c.var.query;
      const agent = c.get("agentSession");
      // An agent has no business on a third machine, nor in having it asked.
      return c.json(await backend.list(space, agent ? { others: othersFor(agent) } : {}));
    })
    .post("/", withBody(CreateTerminalRequest, {}), async (c) => {
      const { spaceId, name, cwd } = c.var.body;
      if (!spaces.has(spaceId)) throw new SpaceNotFoundError(`no space ${spaceId}`);
      return c.json(await backend.spawn({ spaceId, name, ...(await shellFor(spaceId, cwd)) }), 201);
    })
    .get("/:id", async (c) => {
      const terminal = await backend.get(c.req.param("id"));
      return terminal ? c.json(terminal) : c.json({ error: "no such terminal" }, 404);
    })
    .patch("/:id", theirs, withBody(RenameTerminalRequest, {}), async (c) => {
      const { name } = c.var.body;
      if (!(await backend.rename(c.req.param("id"), name))) return c.json({ error: "no such terminal" }, 404);
      return c.json(await backend.get(c.req.param("id")));
    })
    .delete("/:id", theirs, async (c) => {
      if (!(await backend.kill(c.req.param("id")))) return c.json({ error: "no such terminal" }, 404);
      return c.body(null, 204);
    });
};
