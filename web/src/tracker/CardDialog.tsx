import type { TaskView, TrackerCard } from "@meatspace/shared";
import { useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { api, errorText, patchJson } from "../api";
import { linkedParts, ownId } from "../linked/address";
import type { Spaces } from "../spaces/spaces";
import { FixedTaskDialog } from "../tasks/FixedTaskDialog";
import { TaskDialog } from "../tasks/TaskDialog";
import { deleteTask, mayRunHere } from "../tasks/tasks";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { TextArea } from "../ui/Field";
import { RenameDialog } from "../ui/RenameDialog";
import { ErrorState } from "../ui/StatePatterns";
import { feedbackOn, nameOf } from "./cardText";
import { requestUrl } from "./where";

/** What the user is doing to a card in a dialog; a schedule's is edited with what's stored of it. */
export type Changing = { card: TrackerCard; what: "edit" | "remove" | "feedback"; schedule?: TaskView };

/** The dialog for changing a card, or what waits behind it, and for telling its space something about it. */
export function CardDialog({
  card,
  what,
  schedule,
  spaces,
  there,
  onDone,
  onClose,
}: Changing & { spaces: Spaces; there?: string | undefined; onDone: () => Promise<unknown>; onClose: () => void }) {
  const { id, message } = card;
  const name = nameOf(card);
  const agent = spaceAgentApi(card.space.id);
  if (what === "feedback")
    return (
      <TextDialog
        title="Feedback"
        label={name}
        action="Send"
        onSave={async (text) => {
          // The task is named as its own Meatspace knows it.
          await agent.prompt(feedbackOn(id ? { ...card, id: ownId(id) } : card, text));
          await onDone();
        }}
        onClose={onClose}
      />
    );
  if (what === "remove")
    return (
      <ConfirmDelete
        verb="Remove"
        name={name}
        onDelete={async () => {
          if (id) await api(requestUrl(id), { method: "DELETE" });
          else if (message) await agent.cancelQueued(message.id);
          else if (card.schedule) await deleteTask(card.schedule);
          await onDone();
          onClose();
        }}
        onClose={onClose}
      />
    );
  if (schedule) {
    const close = () => {
      onClose();
      void onDone();
    };
    const linked = !!linkedParts(card.space.id);
    // Some are only shown over a link.
    if (linked && !mayRunHere(schedule, spaces))
      return <FixedTaskDialog task={schedule} there={there ?? "the other Meatspace"} onClose={close} />;
    return <TaskDialog spaces={spaces} task={schedule} linked={linked} onClose={close} />;
  }
  if (message)
    return (
      <TextDialog
        title="Edit message"
        label="Message"
        text={message.text}
        action="Save"
        onSave={async (text) => {
          await agent.editQueued(message.id, text);
          await onDone();
        }}
        onClose={onClose}
      />
    );
  if (!id) return null;
  return (
    <RenameDialog
      title="Edit card"
      action="Save"
      name={name}
      onRename={async (title) => {
        await patchJson(requestUrl(id), { title });
        await onDone();
      }}
      onClose={onClose}
    />
  );
}

/** A dialog with one text to write; it closes once `onSave` is done, and says why if that fails. */
function TextDialog({
  title,
  label,
  text: initial = "",
  action,
  onSave,
  onClose,
}: {
  title: string;
  label: string;
  text?: string;
  action: string;
  onSave: (text: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await onSave(text.trim());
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
      primary={action}
      onPrimary={() => void save()}
      primaryDisabled={saving || !text.trim()}
      onClose={onClose}
    >
      <TextArea label={label} rows={4} autoFocus value={text} onChange={(e) => setText(e.currentTarget.value)} />
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
