import { type CreateTerminalRequest, Terminal, TerminalList } from "@meatspace/shared";
import { useSyncExternalStore } from "react";
import { ApiError, api, errorText, patchJson, postJson, Unauthorized } from "../api";
import { atOther } from "../linked/address";

/** How often terminal lists are reloaded (their folders and foreground programs change). */
const POLL_MS = 5000;

/** This Meatspace's terminals, or with `link` those of a linked one that's operated from here. */
const list = (link?: string) => (link === undefined ? "/api/terminals" : atOther(link, "terminals"));
const path = (id: string, link?: string) =>
  link === undefined
    ? `/api/terminals/${encodeURIComponent(id)}`
    : atOther(link, `terminals/${encodeURIComponent(id)}`);

/** One list for each Meatspace, polled while anything shows it, and reloaded when a view opens. */
function makeStore(link?: string) {
  let current: { terminals?: Terminal[]; error?: string } = {};
  const listeners = new Set<() => void>();
  let timer: ReturnType<typeof setInterval> | undefined;

  const refresh = async () => {
    try {
      current = { terminals: TerminalList.parse(await (await api(list(link))).json()) };
    } catch (e) {
      // Refused is no list at all, not the one from before: a linked Meatspace may turn terminals off.
      const refused = e instanceof ApiError && e.status === 403;
      current = { ...(!refused && current), error: errorText(e) };
    }
    for (const l of listeners) l();
  };

  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    // A view that opens (e.g. a terminal just made, or the list after one ended) gets the list now.
    void refresh();
    timer ??= setInterval(() => void refresh(), POLL_MS);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) {
        clearInterval(timer);
        timer = undefined;
      }
    };
  };

  return { refresh, subscribe, current: () => current };
}

const stores = new Map<string | undefined, ReturnType<typeof makeStore>>();
function storeOf(link?: string) {
  const store = stores.get(link) ?? makeStore(link);
  stores.set(link, store);
  return store;
}

/** The live terminals, kept fresh; `refresh` reloads them now. */
export function useTerminals(link?: string) {
  const store = storeOf(link);
  const { terminals, error } = useSyncExternalStore(store.subscribe, store.current);
  return { terminals, error, refresh: store.refresh };
}

/** A dropped terminal socket may mean the login expired: reload, and the app shows the login page. */
export const checkLogin = () =>
  void api("/api/health").catch((e) => {
    if (e instanceof Unauthorized) location.reload();
  });

/** Starts a shell in a space, in `cwd` or else the space's folder; the list shows it at once. */
export async function createTerminal(req: CreateTerminalRequest, link?: string): Promise<Terminal> {
  const terminal = Terminal.parse(await (await postJson(list(link), req)).json());
  await storeOf(link).refresh();
  return terminal;
}

export async function renameTerminal(id: string, name: string, link?: string) {
  await patchJson(path(id, link), { name });
  await storeOf(link).refresh();
}

/** Ends the shell. */
export async function closeTerminal(id: string, link?: string) {
  await api(path(id, link), { method: "DELETE" });
  await storeOf(link).refresh();
}
