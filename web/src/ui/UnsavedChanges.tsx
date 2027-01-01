import { useCallback, useEffect, useRef, useState } from "react";
import { guardLeave, type Route } from "../route";
import { unstored } from "./autosave";
import { Dialog } from "./Dialog";
import { ErrorState } from "./StatePatterns";

/** Where the user was going, with what goes there after all. */
export type Asked = { proceed: () => void };

/**
 * Guards a view's unsaved changes: going anywhere that `keeps` says no to (by default anywhere else)
 * sets `asked` instead, for UnsavedDialog, and closing or reloading the page asks in the browser's own words.
 */
export function useUnsavedGuard(dirty: boolean, keeps?: (to: Route) => boolean) {
  const [asked, setAsked] = useState<Asked>();
  const latest = useRef(asked);
  latest.current = asked;
  const kept = useRef(keeps);
  kept.current = keeps;
  const held = useRef<() => void>(undefined);
  const [arming, setArming] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `arming` puts back a guard that was let go.
  useEffect(() => {
    if (!dirty) return;
    held.current = guardLeave((proceed) => setAsked({ proceed }), kept.current && ((to) => !!kept.current?.(to)));
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", unload);
    // Keeps the page from reloading itself for a new build (shell/serverNotice.ts).
    const holds = {};
    unstored.add(holds);
    return () => {
      unstored.delete(holds);
      held.current?.();
      window.removeEventListener("beforeunload", unload);
    };
  }, [dirty, arming]);
  /** Lets go of the guard, for a change of address that isn't leaving. */
  const release = useCallback(() => held.current?.(), []);
  return {
    asked,
    stay: () => setAsked(undefined),
    release,
    /** Guards again after `release`, if there are still changes. */
    rearm: () => setArming((n) => n + 1),
    /** Goes where the user was going, if they were asked. */
    leave: () => {
      const to = latest.current;
      if (!to) return;
      latest.current = undefined;
      setAsked(undefined);
      release();
      to.proceed();
    },
  };
}

/** The question before unsaved changes are left behind: save them, discard them or stay. */
export function UnsavedDialog({
  what,
  onSave,
  saving,
  saveDisabled,
  error,
  onDiscard,
  onStay,
}: {
  what: string;
  /** Without it, they can't be saved, and the question is only whether to discard them. */
  onSave?: () => void;
  saving?: boolean;
  saveDisabled?: boolean;
  /** Why saving from here didn't work. */
  error?: string;
  onDiscard: () => void;
  onStay: () => void;
}) {
  return (
    <Dialog
      title={onSave ? "Save changes?" : "Discard changes?"}
      narrow
      closeLabel="Stay"
      {...(onSave
        ? {
            primary: saving ? "Saving…" : "Save",
            primaryDisabled: saving || saveDisabled,
            onPrimary: onSave,
            footer: (
              // A save under way can't be taken back.
              <button type="button" className="ms-delete" disabled={saving} onClick={onDiscard}>
                Discard changes
              </button>
            ),
          }
        : { primary: "Discard changes", danger: true, onPrimary: onDiscard })}
      onClose={onStay}
    >
      <p className="ms-dialog-text">{what}</p>
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
