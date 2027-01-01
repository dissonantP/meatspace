import {
  type AgentCrash,
  type CreateSpaceRequest,
  type MoveSpaceRequest,
  type SpaceColor,
  SpaceDeleted,
  SpaceDeletion,
  type SpaceStatus,
  SpaceTree,
  SpaceWithState,
  type WhatsNewReason,
  whatsNewReason,
} from "@meatspace/shared";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { api, errorText, isUnreachable, postJson } from "../api";
import { isMeatspaceHost } from "../meatspaceHost";
import { useRestarts } from "../serverRestart";
import type { Option } from "../ui/Field";
import type { SpaceState } from "../ui/State";
import { machineCodes, machineOf } from "./machine";

/** A space as the App shows it. */
export type Space = {
  id: string;
  name: string;
  /** A linked Meatspace's root that the link doesn't show: only its name is known, and nothing can be done with it. */
  nameOnly?: true;
  state: SpaceState;
  /** Its agent's session id, once it has one, and so a chat; a new conversation changes it. */
  agentId?: string;
  /** Whether a turn that came from you ended since you last looked. */
  newUpdates: boolean;
  /** Why it's in What's new, if it is. */
  reason?: WhatsNewReason;
  /** See SpaceStatus. */
  offlineHost?: string;
  /** See SpaceStatus. */
  asleepHost?: string;
  /** Its tags, if it has any. */
  tags?: string[];
  /** Its own color, if it has one. */
  color?: SpaceColor;
  /** Whether it's marked as needing you. */
  needsYou?: true;
  /** Undefined only for Home. */
  parent?: string;
  children: string[];
  /** The host its agent and folder are on, once it's set. */
  host?: string;
  /** Its machine's short code (see machineCodes), when that isn't Meatspace's own. */
  machineCode?: string;
  /** The agent CLI it runs, e.g. `claude`. */
  agentCli: string;
  /** While it's crashed: when its agent died, and how once that's known. */
  crash?: AgentCrash;
  /** Its folder's path, once it has one. */
  folder?: string;
  /** Where its site is in its folder, once it has one. */
  siteFolder?: string;
  /** While it's blocked: the permission request or question it waits on. */
  waiting?: SpaceStatus["waiting"];
  /** Since when it has waited. */
  waitingSince?: string;
  /** Blocked because its agent CLI's login expired. */
  loginRequired?: true;
  /** Context waiting for the first message that starts its agent. */
  preamble?: string;
};

/** How often spaces are read again, so their states stay current. */
export const POLL_MS = 3000;

/** Every space in tree order, Home first. */
export function spacesFrom(home: SpaceTree): [Space, ...Space[]] {
  const space = (n: SpaceTree, parent?: string): Space => {
    const reason = whatsNewReason(n);
    return {
      id: n.id,
      name: n.name,
      ...(n.nameOnly && { nameOnly: true as const }),
      // An idle space with updates to review shows as that.
      // An idle agent that waits on background work (a Monitor, say) is not just idle: if that stalls, nothing else shows it.
      // A running background subagent is work, so it shows as working; shells and Monitors are often just waiting.
      state:
        n.state === "idle" && n.backgroundSubagents
          ? "working"
          : n.state === "idle" && n.backgroundTasks
            ? "waiting"
            : n.state === "idle" && n.newUpdates
              ? "new"
              : n.state,
      ...(n.agentId && { agentId: n.agentId }),
      newUpdates: n.newUpdates,
      ...(reason && { reason }),
      ...(n.offlineHost && { offlineHost: n.offlineHost }),
      ...(n.asleepHost && { asleepHost: n.asleepHost }),
      ...(n.settings.color && { color: n.settings.color }),
      ...(n.settings.needsYou && { needsYou: true as const }),
      ...(n.settings.tags?.length && { tags: n.settings.tags }),
      ...(parent && { parent }),
      children: n.children.map((c) => c.id),
      ...(n.settings.host && { host: n.settings.host }),
      agentCli: n.settings.agentCli ?? "claude",
      ...(n.crash && { crash: n.crash }),
      ...(n.settings.folder?.path && { folder: n.settings.folder.path }),
      ...(n.settings.siteFolder && { siteFolder: n.settings.siteFolder }),
      ...(n.waiting && { waiting: n.waiting, ...(n.waitingSince && { waitingSince: n.waitingSince }) }),
      ...(n.loginRequired && { loginRequired: true }),
      ...(n.settings.preamble && { preamble: n.settings.preamble }),
    };
  };
  const below = (n: SpaceTree): Space[] => n.children.flatMap((c) => [space(c, n.id), ...below(c)]);
  const all: [Space, ...Space[]] = [space(home), ...below(home)];
  const codes = machineCodes(all.map(machineOf).filter((m) => !isMeatspaceHost(m)));
  for (const s of all) {
    const code = codes.get(machineOf(s));
    if (code) s.machineCode = code;
  }
  return all;
}

async function load() {
  return spacesFrom(SpaceTree.parse(await (await api("/api/spaces")).json()));
}

/** Creates a space; the server fills in what the request leaves out from the app's defaults. */
export async function createSpace(req: CreateSpaceRequest) {
  return SpaceWithState.parse(await (await postJson("/api/spaces", req)).json());
}

/** What deleting a space takes with it: which subspaces, and whether there are files the deletion can remove. */
export async function deletionOf(id: string) {
  return SpaceDeletion.parse(await (await api(`/api/spaces/${encodeURIComponent(id)}/deletion`)).json());
}

/** Moves a space, with its subspaces, under `parentId`, at `index` among its children (default last). */
export async function moveSpace(id: string, parentId: string, index?: number) {
  await postJson(`/api/spaces/${encodeURIComponent(id)}/move`, { parentId, index } satisfies MoveSpaceRequest);
}

/** Deletes a space and its subspaces; with `files`, the folders Meatspace made for them too. Answers which folders stayed, if any. */
export async function deleteSpace(id: string, files: boolean) {
  const res = await api(`/api/spaces/${encodeURIComponent(id)}${files ? "?files=true" : ""}`, { method: "DELETE" });
  return res.status === 204 ? { kept: [] } : SpaceDeleted.parse(await res.json());
}

/** Reviews a space's updates: you've seen them. */
export async function markSeen(id: string) {
  await api(`/api/spaces/${encodeURIComponent(id)}/seen`, { method: "POST" });
}

/**
 * The spaces, kept fresh. `onError` hears about every failed read (the App sends a 401 to the login
 * page); `error` is set only while nothing has loaded yet, so a later blip keeps the last spaces.
 */
export function useSpaces(onError: (e: unknown) => void) {
  /** Home first. */
  const [spaces, setSpaces] = useState<[Space, ...Space[]]>();
  const [error, setError] = useState<string>();
  const [lost, setLost] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setSpaces(await load());
      setError(undefined);
      setLost(false);
    } catch (e) {
      setError(errorText(e));
      setLost(isUnreachable(e));
      onError(e);
    }
  }, [onError]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  return useMemo(() => viewOf(spaces, error, refresh, lost), [spaces, error, refresh, lost]);
}

/** What a link's space key names: a space (its full id, or a prefix of only one), several that share the prefix, or none. */
export type SpaceMatch = { found: "one"; id: string } | { found: "several" } | { found: "none" };

/** Resolves an id or id prefix (an agent's shortened id, in a link) against the known ids. */
export function matchSpace(ids: Iterable<string>, key: string): SpaceMatch {
  const all = [...ids];
  if (all.includes(key)) return { found: "one", id: key };
  const hits = key ? all.filter((id) => id.startsWith(key)) : [];
  const [id] = hits;
  if (hits.length === 1 && id) return { found: "one", id };
  return { found: hits.length ? "several" : "none" };
}

/** The message for a key that names no single space. */
export const noSpaceMessage = (m: SpaceMatch) =>
  m.found === "several" ? "That id matches more than one space" : "This space doesn’t exist";

/** The spaces and the lookups over them. */
export function viewOf(
  spaces: [Space, ...Space[]] | undefined,
  error: string | undefined,
  refresh: () => Promise<void>,
  lost: boolean,
) {
  const byId = new Map((spaces ?? []).map((s) => [s.id, s]));
  const space = (id: string | undefined) => (id ? byId.get(id) : undefined);
  return {
    spaces,
    /** Whether any space is on another machine than Meatspace's, so which one is worth saying. */
    severalMachines: !!spaces?.some((s) => s.machineCode),
    error: spaces ? undefined : error,
    /** The server can't be reached (a deploy restarting it); the poll clears it when it answers again. */
    lost,
    space,
    /** What a link's id or id prefix names. */
    match: (key: string) => matchSpace(byId.keys(), key),
    /** Every blocked or crashed space and every one with new updates, in tree order. */
    /** Every tag in use, sorted. */
    tags: [...new Set((spaces ?? []).flatMap((s) => s.tags ?? []))].sort(),
    whatsNew: spaces?.filter((s): s is Space & { reason: WhatsNewReason } => !!s.reason) ?? [],
    childrenOf: (id: string) => (space(id)?.children ?? []).flatMap((c) => byId.get(c) ?? []),
    /** A space's ancestors, from the top down to its parent. */
    ancestorsOf: (s: Space) => {
      const up: Space[] = [];
      for (let p = space(s.parent); p; p = space(p.parent)) up.unshift(p);
      return up;
    },
    refresh,
  };
}
export type Spaces = ReturnType<typeof viewOf>;

/** Every space as a select's option, in tree order, with its depth. */
export function spaceOptions(spaces: Spaces): Option[] {
  const option = (s: Space, depth: number): Option[] => {
    const under = (at: number) => spaces.childrenOf(s.id).flatMap((c) => option(c, at));
    return s.nameOnly ? under(depth) : [{ value: s.id, label: s.name, depth }, ...under(depth + 1)];
  };
  const [home] = spaces.spaces ?? [];
  return home ? option(home, 0) : [];
}

/** A space with its updates reviewed. */
function seen({ reason, ...s }: Space): Space {
  return {
    ...s,
    newUpdates: false,
    state: s.state === "new" ? "idle" : s.state,
    ...(reason && reason !== "new_updates" && { reason }),
  };
}

/** The spaces as they are once `id`'s updates are reviewed, so they never show while you look at it. */
export function withSeen(view: Spaces, id?: string): Spaces {
  const { spaces } = view;
  if (!id || !spaces) return view;
  return viewOf(spaces.map((s) => (s.id === id ? seen(s) : s)) as typeof spaces, view.error, view.refresh, view.lost);
}

/** Whether the App's page is showing: not in a background tab or a backgrounded app. */
function usePageShowing() {
  return useSyncExternalStore(
    (on) => {
      document.addEventListener("visibilitychange", on);
      return () => document.removeEventListener("visibilitychange", on);
    },
    () => document.visibilityState === "visible",
  );
}

function onFrontChange(on: () => void) {
  const events = ["visibilitychange", "focus", "blur"] as const;
  for (const e of events) window.addEventListener(e, on);
  const every = setInterval(on, 1000);
  return () => {
    for (const e of events) window.removeEventListener(e, on);
    clearInterval(every);
  };
}

/**
 * Whether the App is in front of you: showing, in the window that has focus. Also asked every second, as a window left
 * while a frame in it had focus says nothing.
 */
function useInFront() {
  return useSyncExternalStore(onFrontChange, () => document.visibilityState === "visible" && document.hasFocus());
}

/** The open space while you're looking at it: `shown` is whether it's on screen (on a phone the navigator can cover it). */
export function useLookingAt<T>(open: T | undefined, shown: boolean): T | undefined {
  return usePageShowing() && shown ? open : undefined;
}

/**
 * The updates of the space you're looking at are reviewed once you act in it: a space opened with updates
 * keeps them (and its place in What's new) until its agent starts a turn, which your typing does, or you mark
 * it viewed. After that, updates that arrive while you look at it are reviewed as they come. Returns the space
 * being reviewed, which `withSeen` shows as reviewed already.
 */
export function useReview(looking: Space | undefined, refresh: () => Promise<void>): string | undefined {
  // The space opened with updates and not acted in yet.
  const [held, setHeld] = useState<{ id?: string; held: boolean }>({ held: false });
  const id = looking?.id;
  if (held.id !== id) setHeld({ id, held: !!looking?.newUpdates });
  else if (held.held && looking && (looking.state === "working" || !looking.newUpdates)) setHeld({ id, held: false });
  const unseen = looking?.newUpdates && !(held.id === id && held.held) ? looking.id : undefined;
  useEffect(() => {
    // A failed call leaves the updates for the next look; the refresh says if the session is gone.
    if (unseen)
      void markSeen(unseen)
        .catch(() => {})
        .then(refresh);
  }, [unseen, refresh]);
  return unseen;
}

/** Tells the server you're looking at `spaceId`, so it sends no alerts about it, while the App is in front. */
export function useWatching(spaceId: string | undefined) {
  const restarts = useRestarts();
  const inFront = useInFront();
  useEffect(() => {
    void restarts;
    if (!spaceId || !inFront) return;
    const stream = new EventSource(`/api/notifications/watching/${encodeURIComponent(spaceId)}`);
    return () => stream.close();
  }, [spaceId, restarts, inFront]);
}
