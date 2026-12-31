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
 * settings and place in the tree. The list's order is the order among siblings. Home is at the root, and other
 * spaces can be beside it there.
 * The file is the server's own: it's read once at startup, so hand edits while it runs are overwritten.
 */
export class SpaceStore {
  private readonly file: string;
  private spaces: Space[];
  private readonly hearingListeners = new Set<(space: Space) => void>();
  private readonly needsYouListeners = new Set<(space: Space, needsYou: boolean, by: string, was: boolean) => void>();
  private readonly deleteListeners = new Set<(ids: Set<string>, by?: string) => void>();
  private readonly moveListeners = new Set<(id: string, to: string | null) => void>();
  private readonly placedListeners = new Set<() => void>();

  constructor(
    dataDir: string,
    /** What a new space starts with; its host comes from its parent. */
    private readonly defaults: (host?: string) => SpaceSettings,
  ) {
    this.file = join(dataDir, "spaces.json");
    this.spaces = existsSync(this.file)
      ? StoredSpaces.parse(JSON.parse(readFileSync(this.file, "utf8")))
      : [{ id: HOME_SPACE_ID, name: "Home", parentId: null, settings: defaults(meatspaceHost()) }];
    // Home goes with Meatspace: one that names no machine is on the one that runs it now.
    const home = this.get(HOME_SPACE_ID).settings;
    home.host ??= storedHost(meatspaceHost()).host;
  }

  /** Every space, Home first. */
  list(): readonly Space[] {
    return this.spaces;
  }

  /** The hosts spaces are on, as their settings say. */
  hosts(): Set<string> {
    return new Set(this.spaces.map((s) => hostOf(s.settings)).filter((h) => !isMeatspaceHost(h)));
  }

  /** The spaces at the root beside Home, in their order. */
  roots(): Space[] {
    return this.spaces.filter((s) => s.parentId === null && s.id !== HOME_SPACE_ID);
  }

  /** Home, with every space under it nested in sibling order, then the spaces at the root (see SpaceNode). */
  tree(): SpaceNode {
    const node = ({ id, name, settings }: Space): SpaceNode => ({
      id,
      name,
      settings,
      children: this.childrenOf(id).map(node),
    });
    const home = node(this.get(HOME_SPACE_ID));
    home.children.push(...this.roots().map((s) => ({ ...node(s), root: true as const })));
    return home;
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
    // At the root it starts as one under Home would.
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
    this.checkName(parentId, name);
    const space = { id: randomUUID(), name, parentId, settings, ...(createdBy && { createdBy }) };
    this.place(space, index);
    return space;
  }

  /**
   * Refuses `name` for a space (`id`, or a new one) under `parentId` if another space there has it: names are unique
   * among siblings, so a space's path names it (as links to its docs do). Home's children and the spaces at the root
   * count as siblings, since a path names neither Home nor the root; "Home" itself is taken there.
   */
  checkName(parentId: string | null, name: string, id?: string) {
    const top = parentId === null || parentId === HOME_SPACE_ID;
    if (parentId !== null) this.get(parentId);
    const beside = top ? [...this.childrenOf(HOME_SPACE_ID), ...this.roots()] : this.childrenOf(parentId);
    if (parentId === null && name === this.get(HOME_SPACE_ID).name)
      throw new BadSpaceChangeError(`${name} is taken at the root`);
    const clash = beside.find((s) => s.id !== id && s.name === name);
    if (!clash) return;
    const where = clash.parentId === null ? "The root" : this.get(clash.parentId).name;
    throw new BadSpaceChangeError(`${where} already has a space named ${name}`);
  }

  /**
   * Renames the space and changes its settings, as given; a null setting is unset. Hearing
   * listeners are told when "Hear about subspaces" is among them, and needs-you listeners when that is, with "by": the
   * agent session that made the change, or the user.
   */
  change(id: string, { name, settings = {} }: SpaceChange, by = "user"): Space {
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

  /** Moves a space, with its subtree, under `parentId` or to the root (null); never under itself or a descendant. */
  move(id: string, { parentId, index }: MoveSpaceRequest): Space {
    if (id === HOME_SPACE_ID) throw new BadSpaceChangeError("Home can't be moved");
    const space = this.get(id);
    if (parentId !== null && this.subtree(id).has(parentId))
      throw new BadSpaceChangeError("a space can't move under itself or one of its subspaces");
    this.checkName(parentId, space.name, id);
    if (space.parentId !== parentId) for (const listener of this.moveListeners) listener(id, parentId);
    this.spaces = this.spaces.filter((s) => s.id !== id);
    const moved = { ...space, parentId };
    this.place(moved, index);
    return moved;
  }

  /** Calls `listener` with a space's id and its new parent's just before it is reparented; returns the unsubscribe. */
  onMove(listener: (id: string, to: string | null) => void): () => void {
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
    if (id === HOME_SPACE_ID) throw new BadSpaceChangeError("Home can't be deleted");
    const gone = this.subtree(id);
    for (const listener of this.deleteListeners) listener(new Set(gone), by);
    this.spaces = this.spaces.filter((s) => !gone.has(s.id));
    this.save();
    return gone;
  }

  /** The names from Home's child, or the space at the root, down to the space (just Home's name, for Home). */
  path(id: string): string[] {
    const names: string[] = [];
    for (let space = this.get(id); space.id !== HOME_SPACE_ID; space = this.get(space.parentId)) {
      names.unshift(space.name);
      if (space.parentId === null) break;
    }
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

  private childrenOf(id: string | null) {
    return this.spaces.filter((s) => s.parentId === id);
  }

  /** Puts a space that isn't in the list under `parentId`, at `index` among its siblings (default last), and saves. */
  private place(space: Space, index?: number) {
    const siblings = space.parentId === null ? this.roots() : this.childrenOf(space.parentId);
    const before = index === undefined ? undefined : siblings[index];
    const at = before ? this.spaces.indexOf(before) : this.spaces.length;
    this.spaces = this.spaces.toSpliced(at, 0, space);
    this.save();
  }

  private save() {
    writeJsonFile(this.file, this.spaces);
  }
}
