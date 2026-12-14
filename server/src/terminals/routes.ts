import { CreateTerminalRequest, LOCAL_HOST, RenameTerminalRequest } from "@meatspace/shared";
import { Hono } from "hono";
import { ZodError, z } from "zod";
import { type CommandPrefix, HostError, quote, runOnHost } from "../agents/host-exec";
import { FolderError } from "../agents/registry";
import { withBody, withQuery } from "../http";
import type { SpaceFolders } from "../spaces/folders";
import { SpaceNotFoundError, type SpaceStore } from "../spaces/store";
import { type SpawnOptions, type TerminalBackend, TerminalRequestError } from "./backend";
import { remoteShell } from "./remote";

/** What a terminal on another host needs from the hosts (the agent manager has them). */
export type TerminalHosts = {
  /** `path` as a folder on `host`, if it's allowed there (else FolderError). */
  resolveFolder(path: string, host: string): string;
  /** What runs commands on `host`, else FolderError saying `unless` can't happen. */
  commandPrefix(host: string, unless: string): CommandPrefix;
};

/**
 * Shells under /api/terminals, each in a space: list (`?space=<id>` for one space's), start, get,
 * rename (PATCH) and end one. A new one starts in its space's folder (an Auto folder is made first
 * if needed) unless given another. A space on another host gets its shell there, through the
 * host's command prefix. The live stream is a WebSocket at /api/terminals/:id/stream (socket.ts).
 */
export const terminalRoutes = (
  backend: TerminalBackend,
  spaces: SpaceStore,
  folders: SpaceFolders,
  hosts: TerminalHosts,
) => {
  const hostOf = (spaceId: string) => spaces.get(spaceId).settings.host ?? LOCAL_HOST;
  /** The folder the space's shells start in unless given another: its own, made first if it's Auto. */
  const startFolder = (spaceId: string) =>
    hostOf(spaceId) === LOCAL_HOST ? folders.ensure(spaceId) : folders.agentFolder(spaceId);

  /** Where and how the space's new shell starts. */
  async function shellFor(spaceId: string, cwd?: string): Promise<Omit<SpawnOptions, "spaceId" | "name">> {
    const host = hostOf(spaceId);
    if (host === LOCAL_HOST) return { cwd: cwd ?? startFolder(spaceId) };
    const prefix = hosts.commandPrefix(host, "terminals can't be opened there");
    const folder = cwd ? hosts.resolveFolder(cwd, host) : startFolder(spaceId);
    if ((await runOnHost(prefix, `test -d ${quote(folder)}`)).code !== 0)
      throw new TerminalRequestError(`no folder ${folder} on ${host}`);
    return { cwd: folder, remote: { argv: remoteShell(prefix, folder) } };
  }

  return new Hono()
    .onError((e, c) => {
      if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
      // A space folder that can't be used (gone, or on a host out of reach).
      if (e instanceof TerminalRequestError || e instanceof FolderError) return c.json({ error: e.message }, 400);
      if (e instanceof HostError) return c.json({ error: e.message }, 503);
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
      return c.json((await backend.list()).filter((t) => space === undefined || t.spaceId === space));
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
    .patch("/:id", withBody(RenameTerminalRequest, {}), async (c) => {
      const { name } = c.var.body;
      if (!(await backend.rename(c.req.param("id"), name))) return c.json({ error: "no such terminal" }, 404);
      return c.json(await backend.get(c.req.param("id")));
    })
    .delete("/:id", async (c) => {
      if (!(await backend.kill(c.req.param("id")))) return c.json({ error: "no such terminal" }, 404);
      return c.body(null, 204);
    });
};
