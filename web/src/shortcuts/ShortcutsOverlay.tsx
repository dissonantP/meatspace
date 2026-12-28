import { useEffect, useState } from "react";
import { Dialog } from "../ui/Dialog";
import { ShortcutsEditor } from "./ShortcutsEditor";
import { matches } from "./shortcuts";

/** The keyboard shortcuts dialog, which ? and Ctrl ? open and close; Esc closes it too. */
export function ShortcutsOverlay() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!matches(e, "overlay")) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  if (!open) return null;
  return (
    <Dialog title="Keyboard shortcuts" onClose={() => setOpen(false)}>
      <ShortcutsEditor />
    </Dialog>
  );
}
