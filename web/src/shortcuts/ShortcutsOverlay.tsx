import { Fragment, useEffect, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { SHORTCUTS, togglesShortcuts } from "./shortcuts";
import "./shortcuts.css";

/** The keyboard shortcuts dialog, which ? opens and closes; Esc closes it too. */
export function ShortcutsOverlay() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!togglesShortcuts(e)) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (!open) return null;
  return (
    <Dialog title="Keyboard shortcuts" narrow onClose={() => setOpen(false)}>
      <dl className="ms-shortcuts">
        {SHORTCUTS.map((s) => (
          <Fragment key={s.label}>
            <dt>{s.label}</dt>
            <dd>
              {s.keys.map((combo) => (
                <kbd key={combo.join(" ")}>{combo.join(" ")}</kbd>
              ))}
            </dd>
          </Fragment>
        ))}
      </dl>
    </Dialog>
  );
}
