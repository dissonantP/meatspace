import { HealthResponse, type RestartWaiting } from "@meatspace/shared";
import { useEffect, useState } from "react";
import { noteBoot } from "../serverRestart";
import { POLL_MS } from "../spaces/spaces";
import { usePolled } from "../usePolled";

/** How long "Meatspace restarted" stays up. */
const RESTARTED_MS = 8000;

const parseHealth = (body: unknown) => HealthResponse.parse(body);

/** The entry script's path in an index.html: hashed, so it changes whenever the built UI does. */
export const entryOf = (html: string) => /<script[^>]*type="module"[^>]*src="([^"]+)"/.exec(html)?.[1];

/** How long the user must have stopped typing before the page may reload. */
export const IDLE_MS = 5000;
const RETRY_MS = 1000;

let lastInput = 0;
const noteInput = () => (lastInput = Date.now());

/** Safe to reload: nobody typed in the last few seconds and no dialog is open (its form would be lost). */
export const safeToReload = (now: number, lastInputAt: number, dialogOpen: boolean) =>
  !dialogOpen && now - lastInputAt >= IDLE_MS;

let checking = false;

/**
 * Reloads the page if the server now serves a newer build, waiting until that can't lose work (the message being typed
 * is kept either way, see chat/drafts). A read of the page that fails is tried again, so one bad moment after a restart
 * doesn't leave the page old.
 */
export async function reloadIfNewBuild() {
  if (checking) return;
  checking = true;
  let live: string | undefined;
  try {
    const res = await fetch("/", { cache: "no-store" });
    if (res.ok) live = entryOf(await res.text());
  } catch {
    // Unreachable: tried again below.
  }
  if (!live) {
    setTimeout(() => {
      checking = false;
      void reloadIfNewBuild();
    }, IDLE_MS);
    return;
  }
  if (live === document.querySelector("script[type=module][src]")?.getAttribute("src")) {
    checking = false;
    return;
  }
  const wait = () =>
    safeToReload(Date.now(), lastInput, !!document.querySelector("dialog[open], [role=dialog]"))
      ? location.reload()
      : setTimeout(wait, RETRY_MS);
  wait();
}

/** What the notice says (`lost`: something is wrong; `hold`: nothing starts by itself until it's released), or a restart that waits, with what it waits for (see ConnectionLost). */
export type ServerNotice = { text: string; lost?: true; hold?: true } | RestartWaiting;

/** What the notice says, most pressing first: a restart announced by a deploy, one that happened, a server that can't be reached, a restart waiting for the agents, or a server on hold. */
export function noticeOf(n: {
  restarting: boolean;
  restarted: boolean;
  lost: boolean;
  waiting?: RestartWaiting | undefined;
  onHold?: boolean | undefined;
}): ServerNotice | undefined {
  if (n.restarting) return { text: "Meatspace is restarting for a deploy…" };
  if (n.restarted) return { text: "Meatspace restarted" };
  if (n.lost) return { text: "Connection to the server lost. Reconnecting…", lost: true };
  if (n.waiting?.working.length) return n.waiting;
  if (n.waiting) return { text: "Meatspace is about to restart for a deploy" };
  if (n.onHold) return { text: "On hold: nothing starts by itself", hold: true };
  return undefined;
}

/**
 * Reads the server's boot id every poll, so any restart is noticed, even one between two polls. While a deploy's
 * announcement is up it says so, and once the boot id changes it says Meatspace restarted (open streams reconnect on
 * their own, see useRestarts) and the page reloads itself if the deploy brought a new build.
 */
export function useServerNotice(lost: boolean) {
  useEffect(() => {
    const types = ["keydown", "input"];
    for (const t of types) addEventListener(t, noteInput, true);
    return () => {
      for (const t of types) removeEventListener(t, noteInput, true);
    };
  }, []);
  const { value } = usePolled("/api/health", parseHealth, POLL_MS);
  const [restarted, setRestarted] = useState(false);
  const bootId = value?.bootId;
  useEffect(() => {
    if (!bootId || !noteBoot(bootId)) return;
    setRestarted(true);
    void reloadIfNewBuild();
    const timer = setTimeout(() => setRestarted(false), RESTARTED_MS);
    return () => clearTimeout(timer);
  }, [bootId]);
  return noticeOf({ restarting: !!value?.restarting, restarted, lost, waiting: value?.waiting, onHold: value?.onHold });
}
