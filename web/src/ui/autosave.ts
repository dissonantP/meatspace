import { useCallback, useEffect, useRef, useState } from "react";
import { errorText, isUnreachable } from "../api";
import { Autosaver, RETRY_MS, type SaveState } from "./autosaver";

export type { SaveState };

/** The savers holding an edit that isn't stored (waiting, being saved, held back or failed): a reload would lose it. */
export const unstored = new Set<object>();

/** Those of them whose editor is gone, still trying: nothing on the page would ask before it's left. */
const orphans = new Set<object>();
const askFirst = (e: BeforeUnloadEvent) => orphans.size && e.preventDefault();
const settled = (saver: object) => {
  unstored.delete(saver);
  orphans.delete(saver);
  if (!orphans.size) window.removeEventListener("beforeunload", askFirst);
};

/** A draft's words: itself, or its text. */
const textOf = (draft: unknown) =>
  typeof draft === "string" ? draft : ((draft as { text?: string } | undefined)?.text ?? "");

type Options<F, D> = {
  load: () => Promise<F>;
  /** Saves the draft over `file` (as last loaded or saved, so its version is current) and returns the file now. */
  save: (draft: D, file: F) => Promise<F>;
  toDraft: (file: F) => D;
  /** Whether a draft may be saved; an invalid one is held back. */
  valid?: (draft: D) => boolean;
  /**
   * For an editor that can be taken away with its last save refused (access over a link taken back): what was typed,
   * said then with why, as nothing else would.
   */
  words?: ((draft: D) => string) | undefined;
};

/**
 * A file edited as a draft and saved as you type (see Autosaver): loaded once, and again on
 * `reload`, which drops unsaved edits. `flush` saves a waiting edit now; going away does too.
 * `loads` counts the loads, so an editor that keeps its own copy of the text can start over on each.
 */
export function useAutosavedFile<F, D>({ load, save, toDraft, valid = () => true, words }: Options<F, D>) {
  const [file, setFile] = useState<F>();
  const [loadError, setLoadError] = useState<string>();
  const [unreached, setUnreached] = useState(0);
  const [draft, setDraftState] = useState<D>();
  const [state, setState] = useState<SaveState>({ saving: false, untouched: true });
  const [loads, setLoads] = useState(0);
  const current = useRef<F>(undefined);
  const options = useRef({ load, save, toDraft, valid, words });
  options.current = { load, save, toDraft, valid, words };

  /** Says an edit was refused, when there's no editor left to show it. */
  const sayLost = (error: string, draft: D) =>
    window.alert(`What you typed wasn't saved: ${error}\n\n${(options.current.words ?? textOf)(draft)}`);

  const [saver] = useState(() => {
    const saver: Autosaver<D> = new Autosaver<D>(
      async (d) => {
        if (!current.current) return;
        const f = await options.current.save(d, current.current);
        current.current = f;
        setFile(f);
      },
      (s) => {
        if (orphans.has(saver)) {
          if (saver.pending) return;
          settled(saver);
          // Refused after all, say as it changed there: with no editor left to show it, it's said here.
          if (s.error) sayLost(s.error, saver.value as D);
        } else if (s.saving || s.held || s.error) unstored.add(saver);
        else unstored.delete(saver);
        setState(s);
      },
    );
    return saver;
  });

  const reload = useCallback(() => {
    setLoadError(undefined);
    options.current.load().then(
      (f) => {
        const d = options.current.toDraft(f);
        current.current = f;
        setFile(f);
        setDraftState(d);
        saver.reset(d);
        setLoads((n) => n + 1);
      },
      (e) => {
        setLoadError(errorText(e));
        if (isUnreachable(e)) setUnreached((n) => n + 1);
      },
    );
  }, [saver]);
  useEffect(reload, [reload]);
  // What couldn't be reached is asked again by itself.
  useEffect(() => {
    if (!unreached) return;
    const timer = setTimeout(reload, RETRY_MS);
    return () => clearTimeout(timer);
  }, [unreached, reload]);
  // Once it's gone there's nothing left on the page to lose, after the last save, unless that didn't get there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the editor goes.
  useEffect(
    () => () =>
      void saver.flush().finally(() => {
        if (!saver.pending) {
          const { failed } = saver;
          if (failed && options.current.words) sayLost(failed, saver.value as D);
          return settled(saver);
        }
        orphans.add(saver);
        window.addEventListener("beforeunload", askFirst);
      }),
    [saver],
  );
  // Leaving the page (reload, closing the tab) saves a waiting edit, and asks first while one is.
  const waiting = useRef(false);
  waiting.current = state.saving;
  useEffect(() => {
    const leaving = (e: BeforeUnloadEvent) => {
      if (!waiting.current) return;
      void saver.flush();
      e.preventDefault();
    };
    window.addEventListener("beforeunload", leaving);
    return () => window.removeEventListener("beforeunload", leaving);
  }, [saver]);

  const setDraft = (d: D) => {
    setDraftState(d);
    saver.edit(d, options.current.valid(d));
  };
  return {
    file,
    loadError,
    draft,
    setDraft,
    state,
    loads,
    reload,
    flush: () => saver.flush(),
    unsaved: () => saver.unsaved,
  };
}

/**
 * When the window comes back into focus, loads the file again if it's not at `version` any more (it
 * changed in another tab, or on disk) and `idle` (nothing of ours waits to be saved over it).
 */
export function useReloadWhenChanged(
  fetch: () => Promise<{ version: string }>,
  version: string | undefined,
  idle: boolean,
  reload: () => void,
) {
  const now = useRef({ fetch, version, idle, reload });
  now.current = { fetch, version, idle, reload };
  useEffect(() => {
    const check = () => {
      const { fetch, version, idle, reload } = now.current;
      if (document.visibilityState !== "visible" || !idle || version === undefined) return;
      fetch().then(
        (f) => f.version !== now.current.version && now.current.idle && reload(),
        () => reload(),
      );
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
}

/**
 * A file with a version, edited as a draft and saved as you type (useAutosavedFile), and loaded again
 * on coming back if it changed meanwhile while nothing of ours waits to be saved (useReloadWhenChanged).
 */
export function useVersionedFile<F extends { version: string }, D>(options: Options<F, D>) {
  const edited = useAutosavedFile(options);
  const { state } = edited;
  useReloadWhenChanged(options.load, edited.file?.version, !state.saving && !state.error && !state.held, edited.reload);
  return edited;
}
