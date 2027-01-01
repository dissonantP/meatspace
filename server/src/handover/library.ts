import { isDeepStrictEqual } from "node:util";
import { FlowDefinition, FlowId, FlowName, type FlowNode, RoleId, type Task } from "@meatspace/shared";
import { z } from "zod";
import { SLASH } from "../flows/past-uses";
import { flowPrompt, roleIdOf } from "../flows/prompt";
import { type Reader, withheld } from "../flows/session";
import type { FlowStore } from "../flows/store";
import { parseRole, serializeRole } from "../roles/format";
import type { RoleStore } from "../roles/store";
import { slug } from "../slug";
import type { Handed, SpaceState } from "./state";

/**
 * What a handed space uses of the installation's own: workflows and roles. They aren't a space's, so they're copied
 * and the ones there stay. One that's here under its name already is used; another one of that name stays, and theirs
 * arrives as `name-2`.
 */
export const LibraryPart = z.object({
  flows: z.array(
    z.object({
      id: FlowId,
      definition: FlowDefinition,
      /** Whether the spaces that use it could run it there, without its user saving it first. */
      runs: z.boolean(),
      /** The spaces that use it. */
      spaces: z.array(z.string()),
    }),
  ),
  roles: z.array(z.object({ id: RoleId, text: z.string().max(200_000), spaces: z.array(z.string()) })),
});
export type LibraryPart = z.infer<typeof LibraryPart>;

/** What each arriving one is here. `added`: it's written here, rather than being here already. */
export const Names = z.object({
  flows: z.record(z.string(), z.object({ id: z.string(), name: z.string(), was: z.string(), added: z.boolean() })),
  roles: z.record(z.string(), z.object({ id: z.string(), added: z.boolean() })),
});
export type Names = z.infer<typeof Names>;

/** What decides where an arriving one goes. */
export type Placing = {
  /** This side's link to the old Meatspace, for one that stays unsaved. */
  from: string;
  /** The permission mode, no looser than one arriving may be. */
  mode: (mode: string) => string;
  /** The ids this side's schedules name, which a new workflow doesn't get. */
  named: readonly string[];
};

export type LibraryOptions = {
  flows: FlowStore;
  roles: RoleStore;
  /** What the space's schedules, waiting messages and records name. */
  usedBy: (spaceId: string) => { flows: readonly string[]; texts: readonly string[]; role?: string | undefined };
  /** Who a run in the space would be, for what it may be given. */
  reader: (spaceId: string) => Reader;
};

const roleOf = (node: FlowNode) => (node.type === "subAgent" ? roleIdOf(node) : undefined);

/** The roles its steps name. */
export const rolesOf = (definition: FlowDefinition): string[] => definition.nodes.flatMap((n) => roleOf(n) ?? []);

/** The text with its leading `/name` naming what that workflow is called here. */
export const renamedIn = (names: Names, text: string) =>
  text.replace(SLASH, (all, name) => {
    const flow = Object.values(names.flows).find((f) => f.was === name);
    return flow ? `/${flow.name}` : all;
  });

/** The `n`th name to try for `name`: itself, then `name-2` and on, within `most` characters. */
const numbered = (name: string, n: number, most: number) =>
  n === 1 ? name : `${name.slice(0, most - String(n).length - 1)}-${n}`;

/**
 * The file as it's written here: named as its id, since Claude Code goes by the name inside and another's could pose
 * as an agent that's here, and in no looser permission mode than one arriving may be.
 */
function arrivingRole(text: string, { mode }: Placing, name: string): string {
  const parsed = parseRole(text);
  const { permissionMode } = parsed.fields;
  const capped = permissionMode && mode(permissionMode);
  if (name === parsed.fields.name && capped === permissionMode) return text;
  return serializeRole({ ...parsed.fields, name, ...(capped && { permissionMode: capped as never }) }, parsed);
}

/** The definition with its role steps pointing at what those roles are here. */
const withRoles = (definition: FlowDefinition, roles: Names["roles"]): FlowDefinition => ({
  ...definition,
  nodes: definition.nodes.map((node) => {
    const id = roleOf(node);
    const here = id && roles[id]?.id;
    return here && node.type === "subAgent"
      ? { ...node, data: { ...node.data, commandFilePath: `role:${here}` } }
      : node;
  }),
});

/**
 * One its spaces could run there is the user's to run here, as taking it over is their reading it; where it was
 * another machine's, agents here still don't pass it on (`byAgent`). One they couldn't stays unsaved here too.
 */
function arrivingFlow({ definition, runs }: LibraryPart["flows"][number], from: string): FlowDefinition {
  const { fromHost, byAgent, ...rest } = definition;
  return {
    ...rest,
    ...((byAgent || fromHost) && { byAgent: true }),
    ...(!runs && fromHost && { fromHost: `~link.${from}.limited` }),
  } as FlowDefinition;
}

/** What an agent would be given of it: the same, whatever it's called and however it's drawn. */
const given = ({ id: _, name: __, createdAt: ___, updatedAt: ____, nodes, ...rest }: Record<string, unknown>) => ({
  ...rest,
  nodes: (nodes as FlowNode[]).map(({ position: _, ...node }) => node),
});

export class Library {
  constructor(private readonly opts: LibraryOptions) {}

  /** What each of the part's is to be here. It changes nothing. */
  names(part: LibraryPart, placing: Placing): Names {
    const names: Names = { flows: {}, roles: {} };
    for (const role of part.roles) names.roles[role.id] = this.placeRole(role, placing, names);
    for (const flow of part.flows) names.flows[flow.id] = this.placeFlow(flow, placing, names);
    return names;
  }

  /** Writes what's new. Nothing that's here is changed. */
  take(part: LibraryPart, names: Names, placing: Placing) {
    for (const { id, text } of part.roles) {
      const here = names.roles[id];
      if (!here?.added || this.opts.roles.text(here.id) !== undefined) continue;
      this.opts.roles.add(here.id, arrivingRole(text, placing, here.id));
    }
    for (const flow of part.flows) {
      const here = names.flows[flow.id];
      if (!here?.added) continue;
      const definition = withRoles(arrivingFlow(flow, placing.from), names.roles);
      this.opts.flows.add(here.id, { ...definition, id: here.id, name: here.name });
    }
  }

  /** A workflow as an agent would get it here, for the user to read. */
  read(part: LibraryPart, names: Names, flow: LibraryPart["flows"][number], placing: Placing): string {
    const roles = {
      dir: this.opts.roles.dir,
      get: (id: string) => {
        const arriving = part.roles.find((r) => names.roles[r.id]?.id === id);
        if (!arriving || !names.roles[arriving.id]?.added) return this.opts.roles.get(id);
        return { id, version: "", ...parseRole(arrivingRole(arriving.text, placing, id)).fields };
      },
    };
    const definition = withRoles(arrivingFlow(flow, placing.from), names.roles);
    return flowPrompt({ ...definition, name: names.flows[flow.id]?.name ?? definition.name }, roles, undefined, {
      bare: true,
    });
  }

  /** A role's file as it would be written here. */
  roleText(part: LibraryPart, names: Names, id: string, placing: Placing): string {
    const text = part.roles.find((r) => r.id === id)?.text ?? "";
    return arrivingRole(text, placing, names.roles[id]?.id ?? id);
  }

  private placeRole({ id, text }: LibraryPart["roles"][number], placing: Placing, names: Names) {
    const taken = new Set(Object.values(names.roles).map((r) => r.id));
    for (let n = 1; ; n++) {
      const as = numbered(id, n, 64);
      if (taken.has(as)) continue;
      const here = this.opts.roles.text(as);
      const arriving = arrivingRole(text, placing, as);
      if (here === undefined) return { id: as, added: true };
      if (here === arriving || (n === 1 && here === text)) return { id: as, added: false };
    }
  }

  private placeFlow(flow: LibraryPart["flows"][number], placing: Placing, names: Names) {
    const { flows } = this.opts;
    const theirs = withRoles(arrivingFlow(flow, placing.from), names.roles);
    const was = theirs.name;
    const placed = Object.values(names.flows);
    const here = flows.list();
    for (let n = 1; ; n++) {
      const name = FlowName.parse(numbered(was, n, 64));
      if (placed.some((p) => p.name === name)) continue;
      const same = here.find((f) => f.name === name);
      if (!same) {
        const taken = new Set([...placing.named, ...placed.map((p) => p.id)]);
        let id: string = flow.id;
        const base = slug(name, "workflow");
        for (let i = 1; flows.taken(id) || taken.has(id); i++) id = numbered(base, i, 64);
        return { id, name, was, added: true };
      }
      if (isDeepStrictEqual(given(flows.get(same.id).definition), given(theirs)))
        return { id: same.id, name, was, added: false };
    }
  }

  /** See handover/state.ts. Nothing is dropped: they're the installation's, and spaces that stay may use them. */
  handover(): SpaceState<LibraryPart> {
    return {
      schema: LibraryPart,
      export: (handed) => this.export(handed),
      // Placed and written by the taker, before every other store (see `take`).
      import: () => {},
      drop: () => {},
    };
  }

  private export({ spaces }: Handed): LibraryPart {
    const { flows, roles, usedBy, reader } = this.opts;
    const here = flows.list();
    const users = new Map<string, Set<string>>();
    const roleUsers = new Map<string, Set<string>>();
    const add = (map: Map<string, Set<string>>, key: string, space: string) =>
      map.set(key, (map.get(key) ?? new Set()).add(space));
    for (const space of spaces) {
      const used = usedBy(space);
      const named = used.texts.flatMap((t) => here.find((f) => f.name === SLASH.exec(t)?.[1])?.id ?? []);
      for (const id of [...used.flows, ...named]) add(users, id, space);
      if (used.role) add(roleUsers, used.role, space);
    }
    const found = [...users].flatMap(([id, by]) => {
      if (!here.some((f) => f.id === id)) return [];
      const flow = flows.get(id);
      const runs = [...by].every((space) => !withheld(flow, reader(space)));
      return [{ id: flow.id, definition: flow.definition, runs, spaces: [...by] }];
    });
    for (const flow of found)
      for (const id of rolesOf(flow.definition)) for (const space of flow.spaces) add(roleUsers, id, space);
    const texts = [...roleUsers].flatMap(([id, by]) => {
      const role = roles.get(id);
      const text = role && !("error" in role) ? roles.text(id) : undefined;
      return text === undefined ? [] : [{ id, text, spaces: [...by] }];
    });
    const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
    return { flows: found.sort(byId), roles: texts.sort(byId) };
  }
}

/** Whether a role file has Claude Code run commands of its own, whatever the permission mode. */
export const runsCommands = (text: string) => {
  const { doc } = parseRole(text);
  return doc.has("hooks") || doc.has("mcpServers");
};

/** The workflows the schedules name. */
export const namedBy = (tasks: readonly Task[]) =>
  tasks.flatMap((t) => (t.action.kind === "workflow" ? [t.action.workflow] : []));

/** What a space uses of the library: recorded uses, what its schedules run or call by `/name`, and its role. */
export const usedIn =
  ({ flows, spaces, sessions, inbox, tasks }: UsedRecords) =>
  (spaceId: string) => {
    const scheduled = tasks().filter((t) => t.spaceId === spaceId);
    const waiting = sessions
      .list()
      .flatMap((r) => (r.spaceId === spaceId ? inbox.of(r.id).filter((e) => !e.deliveredAt) : []));
    return {
      flows: [...flows.uses.of(spaceId), ...flows.follows.of(spaceId), ...namedBy(scheduled)],
      texts: [
        ...scheduled.flatMap((t) => (t.action.kind === "prompt" ? [t.action.text] : [])),
        ...waiting.flatMap((e) => ("text" in e && e.text ? [e.text] : [])),
      ],
      role: spaces.get(spaceId).settings.role,
    };
  };

type UsedRecords = {
  flows: Pick<FlowStore, "uses" | "follows">;
  spaces: { get(id: string): { settings: { role?: string | undefined } } };
  sessions: { list(): readonly { id: string; spaceId?: string | undefined }[] };
  inbox: { of(session: string): readonly { deliveredAt?: string | undefined; text?: string | undefined }[] };
  tasks: () => readonly Task[];
};
