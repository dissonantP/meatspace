import { type CreateTerminalRequest, Terminal, TerminalList } from "@meatspace/shared";
import { useSyncExternalStore } from "react";
import { api, errorText, patchJson, postJson, Unauthorized } from "../api";

/** How often terminal lists are reloaded (their folders and foreground programs change). */
const POLL_MS = 5000;

/** One list for the whole app, polled while anything shows it, and reloaded when a view opens. */
let current: { terminals?: Terminal[]; error?: string } = {};
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | undefined;

async function refresh() {
  try {
    current = { terminals: TerminalList.parse(await (await api("/api/terminals")).json()) };
  } catch (e) {
    current = { ...current, error: errorText(e) };
  }
  for (const l of listeners) l();
}

function subscribe(listener: () => void) {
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
}

/** The live terminals, kept fresh; `refresh` reloads them now. */
export function useTerminals() {
  const { terminals, error } = useSyncExternalStore(subscribe, () => current);
  return { terminals, error, refresh };
}

/** A dropped terminal socket may mean the login expired: reload, and the app shows the login page. */
export const checkLogin = () =>
  void api("/api/health").catch((e) => {
    if (e instanceof Unauthorized) location.reload();
  });

const path = (id: string) => `/api/terminals/${encodeURIComponent(id)}`;

/** Starts a shell in a space, in `cwd` or else the space's folder; the list shows it at once. */
export async function createTerminal(req: CreateTerminalRequest): Promise<Terminal> {
  const terminal = Terminal.parse(await (await postJson("/api/terminals", req)).json());
  await refresh();
  return terminal;
}

export async function renameTerminal(id: string, name: string) {
  await patchJson(path(id), { name });
  await refresh();
}

/** The folder a space's new terminal starts in unless given another (an Auto folder is made for it). */
/** Ends the shell. */
export async function closeTerminal(id: string) {
  await api(path(id), { method: "DELETE" });
  await refresh();
}
