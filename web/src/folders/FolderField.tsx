import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import "./folder-field.css";
import { describedBy, Field, FieldHint } from "../ui/Field";
import { IconButton } from "../ui/Icon";

export type FolderFieldProps = {
  label: string;
  /** The chosen folder's path, if one is chosen. */
  path?: string;
  /** Opens the folder browser; the caller renders it, outside its own dialog's form. */
  onBrowse: () => void;
  /** Marks it, e.g. when a submit finds no folder chosen. */
  invalid?: boolean;
  /** What it says while no folder is chosen, e.g. Auto. */
  placeholder?: string;
  /** Beside the label, e.g. an info card. */
  aside?: ReactNode;
  /** What to enter, under it. */
  hint?: string;
  /** Why the typed path is wrong, under it; marks it too. Given at all, it keeps the line for it. */
  error?: string;
} & (
  | {
      /** Gets each change to the typed path, trimmed. */
      onEdit: (path: string) => void;
      onCommit?: never;
    }
  | {
      /**
       * Gets the typed path, trimmed, once the field is left or Enter is pressed (if it changed): for a
       * folder saved as you edit it, so a half-typed path never is.
       */
      onCommit: (path: string) => void;
      onEdit?: never;
    }
);

/**
 * A folder's path, typed or picked with Browse in the folder browser; in the monospace font, like
 * any path.
 */
export function FolderField(props: FolderFieldProps) {
  const { label, path, onBrowse, onEdit, onCommit, invalid, placeholder, aside, hint, error } = props;
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  // What's typed, spaces and all: the path it's given is trimmed. A new path (picked, or loaded) shows
  // unless it's what's typed.
  const [text, setText] = useState(path ?? "");
  useEffect(() => setText((t) => (t.trim() === (path ?? "") ? t : (path ?? ""))), [path]);
  const toEnd = () => {
    if (input.current) input.current.scrollLeft = input.current.scrollWidth;
  };
  const commit = () => {
    if (text.trim() !== (path ?? "")) onCommit?.(text.trim());
  };
  // A long path shows its end: the folder's own name, once the field shows it. A frame later: a
  // dialog it's in opens after its fields' effects, and a closed one has no width.
  const shown = text.trim() === (path ?? "");
  // biome-ignore lint/correctness/useExhaustiveDependencies: scrolls again whenever a new path shows.
  useEffect(() => {
    if (!shown) return;
    const frame = requestAnimationFrame(toEnd);
    return () => cancelAnimationFrame(frame);
  }, [path, shown]);
  return (
    <Field label={label} id={id} aside={aside}>
      <div className="ms-folder-field">
        <input
          ref={input}
          id={id}
          value={text}
          placeholder={placeholder}
          title={path}
          aria-invalid={invalid || !!error || undefined}
          aria-describedby={describedBy(id, hint, error)}
          onChange={(e) => {
            setText(e.currentTarget.value);
            onEdit?.(e.currentTarget.value.trim());
          }}
          onBlur={() => {
            commit();
            toEnd();
          }}
          onKeyDown={(e) => e.key === "Enter" && commit()}
          className="ms-mono"
          spellCheck={false}
        />
        <IconButton name="folder" label="Browse…" onClick={onBrowse} />
      </div>
      {/* Over the error's line, which is empty as a rule. */}
      {hint && <FieldHint id={id}>{hint}</FieldHint>}
      {"error" in props && (
        <span className="ms-field-error" id={`${id}-error`}>
          {error}
        </span>
      )}
    </Field>
  );
}
