import {
  AllowedFoldersSetting,
  CreateSpaceRequest,
  HOME_SPACE_ID,
  MoveSpaceRequest,
  type Space,
  SpaceDefaults,
  type SpaceDeleted,
  type SpaceDeletion,
  SpaceId,
  type SpaceNode,
  SpacesRootSetting,
  type SpaceTree,
  type SpaceWithState,
  UpdateSpaceRequest,
  type WhatsNewEntry,
  whatsNewReason,
} from "@meatspace/shared";
import { type Context, type ErrorHandler, Hono } from "hono";
import { HTTPException } from "hono/http-exception";
import { ZodError, z } from "zod";
import { HostError } from "../agents/host-exec";
import { type AgentManager, NotFoundError as HostNotFoundError } from "../agents/manager";
import { callerMode } from "../agents/modes";
import { isRemote } from "../agents/off-machine";
import { FolderError } from "../agents/registry";
import { agentError } from "../agents/routes";
import { modesUsersOnly, usersOnly } from "../auth/middleware";
import type { SpaceDescriptions } from "../chain/space-descriptions";
import { idParam, withBody, withQuery } from "../http";
import type { MachineLevels } from "../machines/levels";
import { toldStatus } from "../machines/told";
import type { SpaceAgents } from "./agent";
import type { AllowedFolders } from "./allowed-folders";
import type { SpaceDefaultsSetting } from "./defaults";
import { docRoutes } from "./doc-routes";
import { DocExistsError, DocNotFoundError, StaleDocError } from "./docs";
import { NotTextError } from "./files";
import type { SpaceFolders } from "./folders";
import type { SpacesRoot } from "./root";
import { BadSpaceChangeError, SpaceNotFoundError, type SpaceStore } from "./store";
import { Wiki } from "./wiki";

/**
 * Spaces under /api/spaces: the tree, one space, create, change (its name and settings), move, and
 * delete with its subtree (`onDeleted` stops what ran in the spaces gone). And each space's docs,
 * the markdown files in its folder (doc-routes.ts), with the links between them (wiki.ts). Every space comes with its state from its
 * agent (`agents`), which a change of mode or model switches too. What's new lists the spaces that
 * need you; opening a space (`seen`) reviews its updates. One space also comes with the description
 * written for it automatically (`autoDescription`), if any, for its settings.
 */
export const spaceRoutes = (
  spaces: SpaceStore,
  folders: SpaceFolders,
  agents: Pick<SpaceAgents, "stateOf" | "seen" | "useSettings" | "of">,
  /** Agent sessions, for the mode of an agent that makes a space. */
  sessions: Pick<AgentManager, "get" | "ofSpace">,
  levels: MachineLevels,
  onDeleted: (ids: Set<string>) => Promise<void> = async () => {},
  descriptions?: Pick<SpaceDescriptions, "autoOf">,
  /** Reads every space's docs and links in the background, so the first doc opened needn't wait on it. */
  prewarmDocs = false,
) => {
  const wiki = new Wiki(spaces, folders);
  // After startup, not during it.
  if (prewarmDocs) setTimeout(() => void wiki.warm().catch((e) => console.error("reading the docs at start:", e)), 0);
  /**
   * Makes the rename or move, rewriting the links it breaks: an agent's only on this machine, or, for one that only
   * administers part of the tree, only in that part's docs.
   */
  const keepLinks = <T>(c: Context, change: () => T) => {
    const own = c.get("ownOnly");
    return wiki.keepLinksToSpaces(change, !!c.get("agentSession") && !own, own?.has);
  };
  /** How a space stands, as the caller may know it. */
  const statusOf = (c: Context, id: string) => {
    const status = agents.stateOf(id);
    return c.get("agentSession") ? toldStatus(levels, sessions.ofSpace(id), status) : status;
  };
  /** Putting a space at the root, or taking one from there, is the user's: nothing is above it to answer for it. */
  const rootIsUsers = (c: Context, ...parents: (string | null)[]) => {
    if (c.get("agentSession") && parents.includes(null))
      throw new HTTPException(403, { message: "only the user can put a space at the root or move one from there" });
  };
  const withState = (c: Context, space: Space): SpaceWithState => {
    const auto = descriptions?.autoOf(space.id);
    return { ...space, ...statusOf(c, space.id), ...(auto && { autoDescription: auto }) };
  };
  /** Every blocked or crashed space in the tree and every one with new updates, in tree order. */
  const whatsNew = (c: Context): WhatsNewEntry[] =>
    idsOf(spaces.tree()).flatMap((id) => {
      const space = withState(c, spaces.get(id));
      const reason = whatsNewReason(space);
      return reason ? [{ ...space, reason, path: spaces.path(id) }] : [];
    });
  const tree = (c: Context, { children, ...node }: SpaceNode): SpaceTree => ({
    ...node,
    ...statusOf(c, node.id),
    children: children.map((child) => tree(c, child)),
  });
  return (
    new Hono()
      .onError(errorResponses)
      .get("/", (c) => c.json(tree(c, spaces.tree())))
      .get("/whats-new", (c) => c.json(whatsNew(c)))
      // Every space's docs, for following wiki links across spaces.
      .get("/doc-index", async (c) => {
        const index = await wiki.index();
        // An agent can't read another machine's docs, so it isn't told of them.
        const agent = c.get("agentSession");
        return c.json(agent ? index.filter((s) => !isRemote(spaces.get(s.id).settings)) : index);
      })
      .post("/", withBody(CreateSpaceRequest), modesUsersOnly(), async (c) => {
        rootIsUsers(c, c.var.body.parentId);
        const req: CreateSpaceRequest & { createdBy?: string } = spaces.withDefaults(c.var.body);
        // A space an agent makes runs in that agent's mode, as its workers do, so it never gets more than its maker.
        // It records the maker's space, whose agent may then set it up wherever it is.
        const agent = c.get("agentSession");
        if (agent) {
          const session = sessions.get(agent);
          req.settings = { ...req.settings, permissionMode: callerMode(session, spaces) };
          if (session?.spaceId) req.createdBy = session.spaceId;
        }
        return c.json(withState(c, await folders.create(req)), 201);
      })
      .get("/:id", (c) => c.json(withState(c, spaces.get(idParam(c, SpaceId, "space")))))
      // Checked first; then its agent switches to a new mode or model, so one it refuses isn't saved.
      .patch("/:id", withBody(UpdateSpaceRequest), modesUsersOnly(), async (c) => {
        const id = idParam(c, SpaceId, "space");
        // An agent changes its own space and the ones below it (a hook sets its color), and the spaces it made
        // wherever they are, not other branches. Permission modes stay the user's (modesUsersOnly above).
        const caller = c.get("agentSession");
        const own = caller && sessions.get(caller)?.spaceId;
        if (caller && !(own && (spaces.subtree(own).has(id) || spaces.get(id).createdBy === own)))
          throw new HTTPException(403, {
            message: "agents can only change their own space, the spaces below it and the spaces they made",
          });
        const change = folders.checked(id, c.var.body, { chat: !!agents.of(id) });
        // The summary can have the words of agents an agent without full access isn't given.
        await agents.useSettings(id, change.settings ?? {}, { bare: !!c.get("ownOnly") });
        // Links to its docs, which name it by its path, follow a rename; nothing else changes them.
        const save = () => spaces.change(id, change, caller);
        const saved = await (change.name === undefined ? save() : keepLinks(c, save));
        // A folder chosen as Auto is made now.
        return c.json(withState(c, change.settings?.folder ? folders.allocated(saved) : saved));
      })
      .post("/:id/move", withBody(MoveSpaceRequest), async (c) => {
        const id = idParam(c, SpaceId, "space");
        const to = c.var.body;
        // Home's parent is null too; the store says it can't be moved.
        rootIsUsers(c, to.parentId, ...(id === HOME_SPACE_ID ? [] : [spaces.get(id).parentId]));
        return c.json(withState(c, await keepLinks(c, () => spaces.move(id, to))));
      })
      .post("/:id/seen", (c) => {
        agents.seen(idParam(c, SpaceId, "space"));
        return c.body(null, 204);
      })
      // What deleting the space takes with it, for the confirmation.
      .get("/:id/deletion", async (c) => {
        const ids = spaces.subtree(idParam(c, SpaceId, "space"));
        const files = (await folders.madeFolders(ids)).some((f) => f.hasFiles);
        const subspaces = [...ids].slice(1).map((below) => {
          const { name, settings } = spaces.get(below);
          return { id: below, name, ...(settings.host && { host: settings.host }) };
        });
        return c.json({ subspaces, files } satisfies SpaceDeletion);
      })
      // With `?files=true` the folders Meatspace made for them go too, once what ran in them has stopped. Without it, a
      // worktree with nothing unmerged (and an empty Auto folder) goes anyway, in the background; a worktree that stays is listed (200, else 204).
      .delete("/:id", withQuery(z.object({ files: z.string().optional() })), async (c) => {
        const id = idParam(c, SpaceId, "space");
        const force = c.var.query.files === "true";
        const made = await folders.madeFolders(spaces.subtree(id));
        await onDeleted(spaces.delete(id, c.get("agentSession")));
        // The spaces are gone either way.
        if (force) {
          await folders.remove(made).catch((e) => console.error("removing a deleted space's files:", e));
          return c.body(null, 204);
        }
        const { kept } = await folders.tidy(made);
        return kept.length === 0 ? c.body(null, 204) : c.json({ kept } satisfies SpaceDeleted);
      })
      .route("/", docRoutes(folders, wiki))
  );
};

/** The ids in the tree, in tree order. */
const idsOf = ({ id, children }: SpaceNode): string[] => [id, ...children.flatMap(idsOf)];

/** The defaults new spaces start with, under /api/settings/space-defaults. */
export const spaceDefaultsRoutes = (defaults: SpaceDefaultsSetting) =>
  new Hono()
    .onError(errorResponses)
    .get("/", (c) => c.json(defaults.get()))
    .put(
      "/",
      withBody(SpaceDefaults),
      modesUsersOnly(() => defaults.get().permissionMode),
      async (c) => c.json(defaults.set(c.var.body)),
    );

/** The spaces root, under /api/settings/spaces-root (Admin › General). Changing it is the user's: it widens where agents may work. */
export const spacesRootRoutes = (root: SpacesRoot) =>
  new Hono()
    .onError(errorResponses)
    .get("/", (c) => c.json({ path: root.get() }))
    .put("/", usersOnly, withBody(SpacesRootSetting), async (c) => c.json({ path: root.set(c.var.body.path) }));

/** The extra folders agents may work in, under /api/settings/allowed-folders (Admin › General). Changing it is the user's. */
export const allowedFoldersRoutes = (allowed: AllowedFolders) =>
  new Hono()
    .onError(errorResponses)
    .get("/", (c) => c.json({ folders: allowed.get() }))
    // The folder picker for adding one: unlike the agents' folder listing, it isn't limited to the allowed folders.
    .get("/browse", usersOnly, withQuery(z.object({ path: z.string().optional() })), async (c) =>
      c.json(await allowed.browse(c.var.query.path)),
    )
    .put("/", usersOnly, withBody(AllowedFoldersSetting), async (c) =>
      c.json({ folders: allowed.set(c.var.body.folders) }),
    );

/** What the spaces API answers for each kind of failure. */
export const errorResponses: ErrorHandler = (e, c) => {
  if (e instanceof ZodError) return c.json({ error: e.issues[0]?.message ?? "invalid request body" }, 400);
  // A folder that isn't allowed on its host, or a host there's no such one of.
  if (e instanceof FolderError || e instanceof HostNotFoundError) return c.json({ error: e.message }, 400);
  if (e instanceof SpaceNotFoundError || e instanceof DocNotFoundError) return c.json({ error: e.message }, 404);
  if (e instanceof DocExistsError) return c.json({ error: e.message }, 409);
  if (e instanceof NotTextError) return c.json({ error: e.message }, 415);
  if (e instanceof StaleDocError) return c.json({ error: e.message }, 412);
  // The space's host couldn't be reached.
  if (e instanceof HostError) return c.json({ error: e.message }, 503);
  if (e instanceof BadSpaceChangeError) return c.json({ error: e.message }, 409);
  if (e instanceof HTTPException) return c.json({ error: e.message }, e.status);
  // A mode or model the space's agent refused, as its settings changed.
  const res = agentError(e, c);
  if (res) return res;
  throw e;
};
