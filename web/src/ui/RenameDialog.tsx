import { useState } from "react";
import { errorText } from "../api";
import { Dialog } from "./Dialog";
import { TextField } from "./Field";
import { ErrorState } from "./StatePatterns";

/**
 * Renames something: its name, selected, ready to type over. An empty name is marked and can't be
 * saved, the same name just closes, and a failed rename says why and stays open.
 */
export function RenameDialog({
  title,
  name: current,
  onRename,
  onClose,
}: {
  title: string;
  name: string;
  /** Saves the new name, already trimmed; the dialog closes once it's done. */
  onRename: (to: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [name, setName] = useState(current);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const to = name.trim();

  const rename = async () => {
    if (!to) return;
    if (to === current) return onClose();
    setSaving(true);
    setError(undefined);
    try {
      await onRename(to);
      onClose();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  return (
    <Dialog
      narrow
      title={title}
      primary={saving ? "Renaming…" : "Rename"}
      onPrimary={() => void rename()}
      primaryDisabled={saving || !to}
      onClose={onClose}
    >
      <TextField
        label="Name"
        required
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        value={name}
        onChange={(e) => setName(e.currentTarget.value)}
        invalid={!to}
      />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
