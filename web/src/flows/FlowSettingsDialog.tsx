import type { FlowSummary } from "@meatspace/shared";
import { useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { Switch, TextArea } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { changeFlow } from "./api";

/** A workflow's description, which is what gets Claude to pick it, and whether Claude may start it by itself. */
export function FlowSettingsDialog({ flow, onClose }: { flow: FlowSummary; onClose: () => void }) {
  const [description, setDescription] = useState(flow.description ?? "");
  const [autoStart, setAutoStart] = useState(flow.autoStart !== false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();

  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await changeFlow(flow.id, flow.version, { description: description.trim(), autoStart });
      onClose();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  return (
    <Dialog
      wide
      title={`${flow.name} settings`}
      primary={saving ? "Saving…" : "Save"}
      onPrimary={() => void save()}
      primaryDisabled={saving}
      onClose={onClose}
    >
      <TextArea
        label="Description"
        placeholder="When to use it"
        rows={5}
        autoFocus
        value={description}
        onChange={(e) => setDescription(e.currentTarget.value)}
      />
      <Switch label="Claude can start it by itself" checked={autoStart} onChange={setAutoStart} />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
