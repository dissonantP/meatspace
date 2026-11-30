import { useEffect, useRef, useState } from "react";

/**
 * A doc's or folder's name, edited in place: Enter or leaving it renames, Esc puts it back. With
 * `autoFocus` its text is selected, ready to type over (a doc just made, or Rename in a menu).
 * A rename that fails on Enter keeps what was typed, marked invalid (why, as its tooltip), so it can
 * be fixed; one that fails on leaving puts the name back. `onEnter` runs after Enter has renamed it,
 * e.g. to move on to the doc's body.
 */
export function NameInput({
  name,
  label,
  className,
  autoFocus,
  onRename,
  onEnter,
  onDone,
}: {
  name: string;
  label: string;
  className?: string;
  autoFocus?: boolean;
  /** Gets the new name, trimmed, when it's not empty and not the same; why it failed, if it did. */
  onRename: (to: string) => Promise<string | undefined>;
  onEnter?: () => void;
  /** Editing ended: renamed, put back or left as it was. */
  onDone?: () => void;
}) {
  const [text, setText] = useState(name);
  const [invalid, setInvalid] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  // After Enter (which has renamed it) or Esc (which put it back), leaving has nothing to rename.
  const settled = useRef(false);
  useEffect(() => setText(name), [name]);
  useEffect(() => {
    if (autoFocus) input.current?.select();
  }, [autoFocus]);

  /** Renames it to what's typed, if that's a new name; whether it's settled (renamed, or nothing to do). */
  const commit = async () => {
    const to = text.trim();
    if (!to || to === name) {
      setText(name);
      return true;
    }
    const failed = await onRename(to);
    setInvalid(failed);
    return !failed;
  };
  const putBack = () => {
    setText(name);
    setInvalid(undefined);
  };
  return (
    <input
      ref={input}
      className={className ? `ms-name-input ${className}` : "ms-name-input"}
      aria-label={label}
      aria-invalid={!!invalid || undefined}
      title={invalid}
      value={text}
      spellCheck={false}
      onChange={(e) => {
        setText(e.target.value);
        setInvalid(undefined);
      }}
      onFocus={() => {
        settled.current = false;
      }}
      onBlur={() => {
        if (settled.current) return onDone?.();
        void commit().then((ok) => {
          if (!ok) putBack();
          onDone?.();
        });
      }}
      onKeyDown={(e) => {
        const el = e.currentTarget;
        if (e.key === "Enter") {
          e.preventDefault();
          void commit().then((ok) => {
            if (!ok) return;
            settled.current = true;
            onEnter ? onEnter() : el.blur();
          });
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          settled.current = true;
          putBack();
          el.blur();
        }
      }}
    />
  );
}
