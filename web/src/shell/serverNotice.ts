import { HealthResponse, type RestartWaiting } from "@meatspace/shared";
import { useEffect, useState, useSyncExternalStore } from "react";
import { noteBoot } from "../serverRestart";
import { POLL_MS } from "../spaces/spaces";
import { unstored } from "../ui/autosave";
import { usePolled } from "../usePolled";

/** How long "Meatspace restarted" stays up. */
const RESTARTED_MS = 8000;

const parseHealth = (body: unknown) => HealthResponse.parse(body);

/** The entry script's path in an index.html: hashed, so it changes whenever the built UI does. */
export const entryOf = (html: string) => /<script[^>]*type="module"[^>]*src="([^"]+)"/.exec(html)?.[1];

/** How long the user must have stopped typing before the page may reload. */
export const IDLE_MS = 5000;
const RETRY_MS = 1000;
/** The build the page last reloaded itself for: never twice for one, in case something keeps serving it an old page. */
const RELOADED = "reloadedFor";

let lastInput = 0;
/** The text fields typed in, to see whether one still holds something a reload would lose. */
const typedIn = new Set<HTMLInputElement | HTMLTextAreaElement>();
const UNTYPED = ["checkbox", "radio", "range", "color", "file"];

function noteInput({ target }: Event) {
  lastInput = Date.now();
  if (target instanceof HTMLTextAreaElement || (target instanceof HTMLInputElement && !UNTYPED.includes(target.type)))
    typedIn.add(target);
}

/**
 * Whether a frame (a Site) may hold typed text: a field of it was changed, or it's of another origin and can't be
 * looked into. Its key presses don't reach this page.
 */
function frameHoldsText({ contentDocument }: HTMLIFrameElement) {
  if (!contentDocument) return true;
  const fields = contentDocument.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  return [...fields].some((field) => !UNTYPED.includes(field.type) && field.value !== field.defaultValue);
}

/**
 * Whether the page holds something typed that a reload would lose: an edit not yet saved, or a field that isn't kept
 * over a reload (`data-kept` marks those that are).
 */
export function holdsText() {
  for (const field of typedIn) if (!field.isConnected) typedIn.delete(field);
  return (
    unstored.size > 0 ||
    [...typedIn].some((field) => field.value !== "" && !field.closest("[data-kept]")) ||
    [...document.querySelectorAll("iframe")].some(frameHoldsText)
  );
}

/** Safe to reload: nobody typed in the last few seconds, and no open dialog or field holds something that would be lost. */
export const safeToReload = (now: number, lastInputAt: number, unsaved: boolean) =>
  !unsaved && now - lastInputAt >= IDLE_MS;

/** A newer build is served than the one this page runs. */
let stale = false;
const staleListeners = new Set<() => void>();
const onStale = (listener: () => void) => {
  staleListeners.add(listener);
  return () => void staleListeners.delete(listener);
};

/** The user's own reload: it asks first if something typed would be lost. */
export function reloadNow() {
  if (!holdsText() || window.confirm("What you've typed will be lost. Reload?")) location.reload();
}

let checking = false;

/**
 * Reloads the page if the server now serves a newer build, waiting until that can't lose work (the message being typed
 * is kept either way, see chat/drafts) and saying meanwhile that there's a new version. A read of the page that fails is tried again, so one bad moment after a restart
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
  stale = true;
  for (const listener of staleListeners) listener();
  if (globalThis.sessionStorage?.getItem(RELOADED) === live) {
    checking = false;
    return;
  }
  const wait = () => {
    // A popover dialog stays in the page while closed, so only an open one counts.
    const dialog = document.querySelector("dialog[open], [role=dialog]:popover-open");
    if (!safeToReload(Date.now(), lastInput, !!dialog || holdsText())) return void setTimeout(wait, RETRY_MS);
    globalThis.sessionStorage?.setItem(RELOADED, live);
    location.reload();
  };
  wait();
}

/** What the notice says (`lost`: something is wrong; `hold`: nothing starts by itself until it's released), or a restart that waits, with what it waits for (see ConnectionLost). */
export type ServerNotice = { text: string; lost?: true; hold?: true; reload?: true } | RestartWaiting;

/** What the notice says, most pressing first: a restart announced by a deploy, one that happened, a server that can't be reached, a newer build than the page's, a restart waiting for the agents, or a server on hold. */
export function noticeOf(n: {
  restarting: boolean;
  restarted: boolean;
  lost: boolean;
  stale?: boolean | undefined;
  waiting?: RestartWaiting | undefined;
  onHold?: boolean | undefined;
}): ServerNotice | undefined {
  if (n.restarting) return { text: "Meatspace is restarting for a deploy…" };
  if (n.restarted) return { text: "Meatspace restarted" };
  if (n.lost) return { text: "Connection to the server lost. Reconnecting…", lost: true };
  if (n.stale) return { text: "There's a new version of Meatspace", reload: true };
  if (n.waiting?.working.length) return n.waiting;
  if (n.waiting) return { text: "Meatspace is about to restart for a deploy" };
  if (n.onHold) return { text: "On hold: nothing starts by itself", hold: true };
  return undefined;
}

/**
 * Reads the server's boot id every poll, and on coming back to the page, so any restart is noticed, even one between two
 * polls. While a deploy's announcement is up it says so, and once the boot id changes it says Meatspace restarted (open
 * streams reconnect on their own, see useRestarts). The page reloads itself if it isn't the build served: checked after
 * a restart, and at the first reading, as a page restored from a browser's cache may be from before a deploy.
 */
export function useServerNotice(lost: boolean) {
  useEffect(() => {
    const types = ["keydown", "input"];
    for (const t of types) addEventListener(t, noteInput, true);
    return () => {
      for (const t of types) removeEventListener(t, noteInput, true);
    };
  }, []);
  const { value, refresh } = usePolled("/api/health", parseHealth, POLL_MS);
  useEffect(() => {
    const back = () => document.visibilityState === "visible" && void refresh();
    document.addEventListener("visibilitychange", back);
    return () => document.removeEventListener("visibilitychange", back);
  }, [refresh]);
  const [restarted, setRestarted] = useState(false);
  const bootId = value?.bootId;
  useEffect(() => {
    if (!bootId) return;
    const again = noteBoot(bootId);
    void reloadIfNewBuild();
    if (!again) return;
    setRestarted(true);
    const timer = setTimeout(() => setRestarted(false), RESTARTED_MS);
    return () => clearTimeout(timer);
  }, [bootId]);
  return noticeOf({
    restarting: !!value?.restarting,
    restarted,
    lost,
    stale: useSyncExternalStore(onStale, () => stale),
    waiting: value?.waiting,
    onHold: value?.onHold,
  });
}
