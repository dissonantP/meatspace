import type { ReactNode } from "react";
import type { SaveState } from "./autosave";
import { Glyph } from "./Icon";
import "./save-status.css";

/**
 * The small mark beside an autosaved thing, once it's been edited: Saving…, a Saved tick, Not saved while an edit is held
 * back as invalid, or why it wasn't saved (with a way out, e.g. Reload).
 */
export function SaveStatus({ state, action }: { state: SaveState; action?: ReactNode }) {
  if (state.untouched && !state.error) return null;
  if (state.error)
    return (
      <span className="ms-save-status error" role="alert">
        <span>Not saved: {state.error}</span>
        {action}
      </span>
    );
  return (
    <span className="ms-save-status" role="status">
      {state.saving ? (
        "Saving…"
      ) : state.held ? (
        "Not saved"
      ) : (
        <>
          <Glyph name="check" />
          Saved
        </>
      )}
    </span>
  );
}

/** Drops unsaved edits for what's on disk now: the way out when a save failed because the file changed. */
export function ReloadButton({ onClick }: { onClick: () => void }) {
  return (
    <button type="button" onClick={onClick}>
      Reload
    </button>
  );
}
