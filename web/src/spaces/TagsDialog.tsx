import { useId, useState } from "react";
import { errorText } from "../api";
import { Dialog } from "../ui/Dialog";
import { TextField } from "../ui/Field";
import { ErrorState } from "../ui/StatePatterns";
import { updateSpace } from "./spaceSettings";
import type { Space } from "./spaces";
import "./tags-dialog.css";

/**
 * Edits a space's tags: a text box that suggests the tags already in use as you type. Enter or a comma adds
 * what's typed; a tag's button removes it. Save keeps any text still in the box too.
 */
export function TagsDialog({
  space,
  known,
  onSaved,
  onClose,
}: {
  space: Space;
  /** Every tag in use, offered as suggestions. */
  known: string[];
  onSaved: () => void;
  onClose: () => void;
}) {
  const [tags, setTags] = useState(space.tags ?? []);
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const id = useId();
  const list = `${id}-known`;

  const withTyped = (): string[] => {
    const typed = text.trim();
    return typed && !tags.includes(typed) ? [...tags, typed] : tags;
  };
  const add = () => {
    setTags(withTyped());
    setText("");
  };
  const save = async () => {
    setSaving(true);
    setError(undefined);
    try {
      await updateSpace(space.id, { settings: { tags: withTyped() } });
      onSaved();
      onClose();
    } catch (e) {
      setError(errorText(e));
      setSaving(false);
    }
  };

  return (
    <Dialog
      narrow
      title={`Tags: ${space.name}`}
      primary={saving ? "Saving…" : "Save"}
      onPrimary={() => void save()}
      primaryDisabled={saving}
      onClose={onClose}
    >
      <TextField
        label="Tags"
        list={list}
        autoFocus
        value={text}
        onChange={(e) => {
          const v = e.currentTarget.value;
          // Picking a suggestion from the list adds it at once; a comma ends a tag.
          if (known.includes(v) || v.endsWith(",")) {
            const tag = v.replace(/,$/, "").trim();
            setTags(tag && !tags.includes(tag) ? [...tags, tag] : tags);
            setText("");
          } else setText(v);
        }}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || !text.trim()) return;
          // Adds the tag instead of saving.
          e.preventDefault();
          add();
        }}
      />
      <datalist id={list}>
        {known
          .filter((t) => !tags.includes(t))
          .map((t) => (
            <option key={t} value={t} />
          ))}
      </datalist>
      <div className="ms-tags">
        {tags.map((t) => (
          <button
            key={t}
            type="button"
            className="ghost"
            aria-label={`Remove ${t}`}
            onClick={() => setTags(tags.filter((x) => x !== t))}
          >
            {t} ×
          </button>
        ))}
      </div>
      {error && <ErrorState message={error} />}
    </Dialog>
  );
}
