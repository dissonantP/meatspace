import { Fragment, useEffect, useState } from "react";
import { IconButton } from "../ui/Icon";
import { ErrorState } from "../ui/StatePatterns";
import { assignable, comboOf, keyLabel } from "./keys";
import { clashes, keysOf, SHORTCUTS, type Shortcut, setRecording } from "./shortcuts";
import { useChangedShortcuts, useShortcutSettings } from "./store";
import "./shortcuts.css";

/** Which of a shortcut's keys is waiting for new ones: its place among them. */
type Recording = { shortcut: Shortcut; at: number };

/**
 * While recording, the next key press becomes the keys and does nothing else. Esc gives up, Backspace or Delete
 * takes the old keys away, and Tab moves on as ever.
 */
function useRecorder(recording: Recording | undefined, done: (keys?: string | null) => void) {
  useEffect(() => {
    if (!recording) return;
    setRecording(true);
    const onKey = (e: KeyboardEvent) => {
      const combo = comboOf(e);
      if (combo === "Tab" || combo === "Shift+Tab") return done();
      e.preventDefault();
      e.stopPropagation();
      if (!combo) return;
      if (combo === "Escape") done();
      else if (combo === "Backspace" || combo === "Delete") done(null);
      else if (assignable(combo)) done(combo);
    };
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      setRecording(false);
    };
  });
}

/**
 * Every shortcut with its keys: a click on a key then a press changes it. A changed one can be reset, and two with
 * the same keys say so. The Settings section and the overlay both show this.
 */
export function ShortcutsEditor() {
  const changed = useChangedShortcuts();
  const { save, error } = useShortcutSettings();
  const [recording, setWaiting] = useState<Recording>();
  useRecorder(recording, (combo) => {
    setWaiting(undefined);
    const id = recording?.shortcut.id;
    if (!recording || !id || combo === undefined) return;
    const keys = [...keysOf(recording.shortcut, changed)];
    keys.splice(recording.at, 1, ...(combo ? [combo] : []));
    save(id, [...new Set(keys)]);
  });

  const row = (s: Shortcut) => {
    const keys = keysOf(s, changed);
    const also = [...new Set(keys.flatMap((k) => clashes(s, k, changed)))];
    // With none, one empty place to record into.
    const places = keys.length ? keys : [""];
    return (
      <Fragment key={s.label}>
        <dt>
          {s.label}
          {also.length > 0 && <p className="ms-shortcuts-clash">Same keys as: {also.map((a) => a.label).join(", ")}</p>}
        </dt>
        <dd>
          {s.id && changed[s.id] && (
            <IconButton name="reset" label={`Reset ${s.label}`} className="ghost" onClick={() => s.id && save(s.id)} />
          )}
          {places.map((combo, at) => {
            const waiting = recording?.shortcut === s && recording.at === at;
            const shown = waiting ? "Press keys…" : combo ? keyLabel(combo) : "Not set";
            return s.id ? (
              <button
                key={combo}
                type="button"
                className="ms-shortcuts-key"
                aria-label={`Change ${s.label}: ${shown}`}
                aria-pressed={waiting}
                onClick={(e) => {
                  // Safari doesn't focus a clicked button, and the blur below is what gives up.
                  e.currentTarget.focus();
                  setWaiting({ shortcut: s, at });
                }}
                onBlur={() => setWaiting(undefined)}
              >
                <kbd>{shown}</kbd>
              </button>
            ) : (
              <kbd key={combo}>{shown}</kbd>
            );
          })}
        </dd>
      </Fragment>
    );
  };

  return (
    <>
      {error && <ErrorState message={error} />}
      <p className="ms-shortcuts-help">
        Click a key to change it. Esc cancels, Backspace removes it. In the sidebar, arrows move and Enter opens. The
        terminal keeps its own keys.
      </p>
      <dl className="ms-shortcuts">{SHORTCUTS.filter((s) => s.id).map(row)}</dl>
      <h3 className="ms-shortcuts-fixed">Fixed</h3>
      <dl className="ms-shortcuts">{SHORTCUTS.filter((s) => !s.id).map(row)}</dl>
    </>
  );
}
