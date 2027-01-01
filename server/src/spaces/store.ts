import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CreateSpaceRequest,
  DEFAULT_AGENT_CLI,
  HOME_SPACE_ID,
  type MoveSpaceRequest,
  Space,
  type SpaceColor,
  type SpaceFolder,
  SpaceId,
  type SpaceNode,
  SpaceSettings,
} from "@meatspace/shared";
import { z } from "zod";
import { hostOf, isMeatspaceHost, meatspaceHost, storedHost } from "../agents/off-machine";
import { addNew, type SpaceState } from "../handover/state";
import { writeJsonFile } from "../json-file";

export class SpaceNotFoundError extends Error {}
/** A change the tree doesn't allow: moving or deleting Home, or moving a space under itself. */
export class BadSpaceChangeError extends Error {}

const StoredSpaces = z.array(Space);
const NewSpace = CreateSpaceRequest.extend({ settings: SpaceSettings.default({}), createdBy: SpaceId.optional() });
type NewSpace = z.input<typeof NewSpace>;
/** A new name, and settings to set; a null role, model or description is unset. */
export type SpaceChange = {
  name?: string;
  settings?: Omit<Partial<SpaceSettings>, "role" | "model" | "description" | "preamble" | "color"> & {
    role?: string | null;
    model?: string | null;
    description?: string | null;
    preamble?: string | null;
    color?: SpaceColor | null;
  };
};

/**
 * Meatspace's spaces, kept apart from their folders in `<config>/spaces.json`: each space's name,
 * settings and place in the tree. The list's order is the order among siblings. Home is the root.
 * The file is the server's own: it's read once at startup, so hand edits while it runs are overwritten.
 */
export class SpaceStore {
  private readonly file: string;
  private spaces: Space[];
  private readonly hearingListeners = new Set<(space: Space) => void>();
  private readonly needsYouListeners = new Set<(space: Space, needsYou: boolean, by: string, was: boolean) => void>();
  private readonly deleteListeners = new Set<(ids: Set<string>, by?: string) => void>();
  private readonly moveListeners = new Set<(id: string, to: string) => void>();
  private readonly placedListeners = new Set<() => void>();

  private holds: (id: string) => string | undefined = () => undefined;

  /** Has `why` say which spaces can't be changed just now, and why (those being handed to another Meatspace). */
  holdBy(why: (id: string) => string | undefined) {
    this.holds = why;
  }

  /** Why the space can't be changed, if it can't. */
  held(id: string): string | undefined {
    return this.holds(id);
  }

  private assertFree(...ids: string[]) {
    for (const id of ids) {
      const why = this.holds(id);
      if (why) throw new BadSpaceChangeError(why);
    }
  }

  constructor(
    dataDir: string,
    /** What a new space starts with; its host comes from its parent. */
    private readonly defaults: (host?: string) => SpaceSettings,
  ) {
    this.file = join(dataDir, "spaces.json");
    this.spaces = existsSync(this.file)
      ? StoredSpaces.parse(JSON.parse(readFileSync(this.file, "utf8")))
      : [{ id: HOME_SPACE_ID, name: meatspaceHost(), parentId: null, settings: defaults(meatspaceHost()) }];
    // Home goes with Meatspace: it's this machine's own space, named after it, and one that names no machine is on
    // the one that runs it now.
    const home = this.get(HOME_SPACE_ID);
    // A name the user gave it stays.
    if (home.name === "Home") home.name = meatspaceHost();
    home.settings.host ??= storedHost(meatspaceHost()).host;
    // Spaces an older version kept beside Home, with no space above them, are under it.
    for (const s of this.spaces) if (s.id !== HOME_SPACE_ID) s.parentId ??= HOME_SPACE_ID;
  }

  /** Every space, Home first. */
  list(): readonly Space[] {
    return this.spaces;
  }

  /** The hosts spaces are on, as their settings say. */
  hosts(): Set<string> {
    return new Set(this.spaces.map((s) => hostOf(s.settings)).filter((h) => !isMeatspaceHost(h)));
  }

  /** Home, with every space under it nested in sibling order. */
  tree(): SpaceNode {
    const node = ({ id, name, settings }: Space): SpaceNode => ({
      id,
      name,
      settings,
      children: this.childrenOf(id).map(node),
    });
    return node(this.get(HOME_SPACE_ID));
  }

  has(id: string): boolean {
    return this.spaces.some((s) => s.id === id);
  }

  get(id: string): Space {
    const space = this.spaces.find((s) => s.id === id);
    if (!space) throw new SpaceNotFoundError(`no space ${id}`);
    return space;
  }

  /** The request with what it leaves unset filled in: the defaults, and the parent's host (if it isn't this machine). */
  withDefaults<T extends CreateSpaceRequest>(req: T): T {
    const { host } = this.get(req.parentId ?? HOME_SPACE_ID).settings;
    const { model, ...defaults } = this.defaults(req.settings?.host ?? host);
    // The default model is a name of the default CLI's.
    const cli = req.settings?.agentCli;
    const same = !cli || cli === (defaults.agentCli ?? DEFAULT_AGENT_CLI);
    return {
      ...req,
      settings: { ...defaults, ...(same && model && { model }), ...(host && { host }), ...req.settings },
    };
  }

  /**
   * Creates the space with the request's settings as they are (see withDefaults), its folder as
   * stored: a request's folder choice is SpaceFolders' to turn into a folder.
   */
  create(req: NewSpace): Space {
    const { parentId, index, name, settings, createdBy } = NewSpace.parse(req);
    this.assertFree(parentId);
    this.checkName(parentId, name);
    const space = { id: randomUUID(), name, parentId, settings, ...(createdBy && { createdBy }) };
    this.place(space, index);
    return space;
  }

  /**
   * Refuses `name` for a space (`id`, or a new one) under `parentId` if another space there has it:
   * names are unique among siblings, so a space's path from Home names it (as links to its docs do). Those links
   * name Home "Home" while it has its machine's name (see wiki.ts), so no child of it can.
   */
  checkName(parentId: string, name: string, id?: string) {
    const parent = this.get(parentId);
    if (parentId === HOME_SPACE_ID && name === "Home")
      throw new BadSpaceChangeError("The name Home is reserved: pick another");
    if (this.childrenOf(parentId).some((s) => s.id !== id && s.name === name))
      throw new BadSpaceChangeError(`${parent.name} already has a space named ${name}`);
  }

  private nameFree(parentId: string, name: string, id: string): boolean {
    const reserved = parentId === HOME_SPACE_ID && name === "Home";
    return !reserved && !this.childrenOf(parentId).some((s) => s.id !== id && s.name === name);
  }

  /**
   * Renames the space and changes its settings, as given; a null setting is unset. Hearing
   * listeners are told when "Hear about subspaces" is among them, and needs-you listeners when that is, with "by": the
   * agent session that made the change, or the user.
   */
  change(id: string, { name, settings = {} }: SpaceChange, by = "user"): Space {
    this.assertFree(id);
    const space = this.get(id);
    // A model and thinking level are one CLI's own names, so a change of CLI takes neither along.
    const switched =
      settings.agentCli !== undefined && settings.agentCli !== (space.settings.agentCli ?? DEFAULT_AGENT_CLI);
    const kept = switched ? { ...space.settings, model: undefined, effort: undefined } : space.settings;
    const merged = Object.fromEntries(
      Object.entries({ ...kept, ...settings }).filter(([, v]) => v !== null && v !== undefined),
    );
    const changed = this.update({ ...space, name: name ?? space.name, settings: SpaceSettings.parse(merged) });
    if (settings.hearAboutSubspaces) for (const listener of this.hearingListeners) listener(changed);
    if (settings.needsYou !== undefined)
      for (const listener of this.needsYouListeners)
        listener(changed, settings.needsYou ?? false, by, space.settings.needsYou ?? false);
    return changed;
  }

  /** Marks the space as needing the user or not, as Meatspace itself judges (see NeedsYou): no listener is told. */
  markNeedsYou(id: string, needsYou: boolean) {
    const space = this.get(id);
    this.update({ ...space, settings: { ...space.settings, needsYou } });
  }

  /** Calls `listener` when the user or an agent (`by`: its session) sets the needs-you marker, also to what it was. */
  onNeedsYouSet(listener: (space: Space, needsYou: boolean, by: string, was: boolean) => void) {
    this.needsYouListeners.add(listener);
  }

  /** Calls `listener` with the space whenever its "Hear about subspaces" changes; returns the unsubscribe. */
  onHearingChange(listener: (space: Space) => void): () => void {
    this.hearingListeners.add(listener);
    return () => this.hearingListeners.delete(listener);
  }

  setFolder(id: string, folder: SpaceFolder): Space {
    return this.change(id, { settings: { folder } });
  }

  /** Moves a space, with its subtree, under `parentId`; never under itself or one of its descendants. */
  move(id: string, { parentId, index }: MoveSpaceRequest): Space {
    if (id === HOME_SPACE_ID) throw new BadSpaceChangeError(`${this.get(id).name} can't be moved`);
    const space = this.get(id);
    this.assertFree(id, parentId);
    if (this.subtree(id).has(parentId))
      throw new BadSpaceChangeError("a space can't move under itself or one of its subspaces");
    this.checkName(parentId, space.name, id);
    if (space.parentId !== parentId) for (const listener of this.moveListeners) listener(id, parentId);
    this.spaces = this.spaces.filter((s) => s.id !== id);
    const moved = { ...space, parentId };
    this.place(moved, index);
    return moved;
  }

  /** Calls `listener` with a space's id and its new parent's just before it is reparented; returns the unsubscribe. */
  onMove(listener: (id: string, to: string) => void): () => void {
    this.moveListeners.add(listener);
    return () => this.moveListeners.delete(listener);
  }

  /** Calls `listener` with the ids of a space and its subspaces (and who deleted them) just before they go; returns the unsubscribe. */
  onDelete(listener: (ids: Set<string>, by?: string) => void): () => void {
    this.deleteListeners.add(listener);
    return () => this.deleteListeners.delete(listener);
  }

  /** Deletes a space and every space under it; returns their ids. `by` is the agent session that did it, if one did. */
  delete(id: string, by?: string): Set<string> {
    if (id === HOME_SPACE_ID) throw new BadSpaceChangeError(`${this.get(id).name} can't be deleted`);
    const gone = this.subtree(id);
    this.assertFree(...gone);
    for (const listener of this.deleteListeners) listener(new Set(gone), by);
    this.spaces = this.spaces.filter((s) => !gone.has(s.id));
    this.save();
    return gone;
  }

  /** The names from Home's child down to the space (just Home's name, for Home). */
  path(id: string): string[] {
    const names: string[] = [];
    for (let space = this.get(id); space.parentId !== null; space = this.get(space.parentId)) names.unshift(space.name);
    return names.length ? names : [this.get(id).name];
  }

  /** The ids of a space and everything under it. */
  subtree(id: string): Set<string> {
    this.get(id);
    const ids = new Set([id]);
    for (const s of ids) for (const child of this.childrenOf(s)) ids.add(child.id);
    return ids;
  }

  /** Calls `listener` after a space was set to another machine. */
  onPlaced(listener: () => void) {
    this.placedListeners.add(listener);
  }

  /** Replaces the space with the same id, in place, and saves. */
  private update(space: Space): Space {
    const placed = hostOf(this.get(space.id).settings) !== hostOf(space.settings);
    this.spaces = this.spaces.map((s) => (s.id === space.id ? space : s));
    this.save();
    if (placed) for (const listener of this.placedListeners) listener();
    return space;
  }

  /** The space's direct children, in sibling order. */
  children(id: string): Space[] {
    this.get(id);
    return this.childrenOf(id);
  }

  private childrenOf(id: string) {
    return this.spaces.filter((s) => s.parentId === id);
  }

  /** Puts a space that isn't in the list under `parentId`, at `index` among its siblings (default last), and saves. */
  private place(space: Space & { parentId: string }, index?: number) {
    const before = index === undefined ? undefined : this.childrenOf(space.parentId)[index];
    const at = before ? this.spaces.indexOf(before) : this.spaces.length;
    this.spaces = this.spaces.toSpliced(at, 0, space);
    this.save();
  }

  private save() {
    writeJsonFile(this.file, this.spaces);
  }

  /** See handover/state.ts. Dropped spaces aren't deleted ones: no listener closes their tasks or briefs on them. */
  handover(): SpaceState<Space[]> {
    return {
      schema: StoredSpaces,
      export: ({ spaces }) => this.spaces.filter((s) => spaces.has(s.id)),
      import: (part, { spaces, under, mode, folder, gone, role }) => {
        if (spaces.has(under)) throw new BadSpaceChangeError("a space can't be taken under one that's being taken");
        const arriving = part
          .filter((s) => spaces.has(s.id) && s.id !== HOME_SPACE_ID && !this.has(s.id))
          .map(({ createdBy, settings: { host: _, folders: __, permissionMode, ...settings }, ...s }) => ({
            ...s,
            ...(createdBy && spaces.has(createdBy) && { createdBy }),
            parentId: s.parentId && spaces.has(s.parentId) ? s.parentId : under,
            settings: SpaceSettings.parse({
              ...settings,
              // Never as a folder Meatspace made, which it may remove. One not made yet stays so.
              ...(settings.folder?.path && {
                // One that's gone is left out, so the space gets a new one when its agent starts.
                folder: gone(settings.folder.path)
                  ? undefined
                  : { kind: "existing", path: folder(settings.folder.path) },
              }),
              ...(permissionMode && { permissionMode: mode(permissionMode) }),
              ...(settings.role && { role: role(settings.role) }),
            }),
          }));
        const before = this.spaces;
        this.spaces = addNew(before, arriving, (s) => s.id);
        try {
          for (const space of arriving) {
            const { id, name, parentId } = space;
            // The name may have been taken here since it was checked: by then it can't be refused.
            for (let n = 2; !this.nameFree(parentId, space.name, id); n++) space.name = `${name} (${n})`;
            const above = new Set<string>();
            for (let up: string | null = id; up; up = this.get(up).parentId) {
              if (above.has(up)) throw new BadSpaceChangeError(`${name} would be under itself`);
              above.add(up);
            }
          }
        } catch (e) {
          this.spaces = before;
          throw e;
        }
        this.save();
      },
      drop: ({ spaces }) => {
        // What stays behind of their subspaces goes under the nearest space above that stays.
        const stays = (id: string | null): string | null => (id && spaces.has(id) ? stays(this.get(id).parentId) : id);
        const kept = this.spaces.filter((s) => !spaces.has(s.id)).map((s) => ({ ...s, parentId: stays(s.parentId) }));
        this.spaces = kept;
        this.save();
      },
    };
  }

  /** Takes the folders off spaces that were handed over, so nothing done with what stays here can touch their files. */
  forgetFolders(ids: ReadonlySet<string>) {
    this.spaces = this.spaces.map((s) => {
      if (!ids.has(s.id)) return s;
      const { folder: _, folders: __, ...settings } = s.settings;
      return { ...s, settings };
    });
    this.save();
  }
}
