import { type ReactNode, useState } from "react";
import { Row } from "./Row";
import "./picker.css";

/**
 * A picker of `matches` for what's being typed (`typed`, undefined when nothing is): the arrows pick,
 * Enter or Tab chooses the picked one, and Esc closes it until `typed` changes.
 */
export function usePicker<T>(typed: string | undefined, matches: T[], choose: (match: T) => void) {
  /** What was typed when Esc closed the picker. */
  const [dismissed, setDismissed] = useState<string>();
  /** The picked match, for what was typed when it was picked: typing more starts from the top. */
  const [picked, setPicked] = useState({ typed, at: 0 });
  const shown = typed === undefined || dismissed === typed ? [] : matches;
  const active = picked.typed === typed ? Math.min(picked.at, Math.max(shown.length - 1, 0)) : 0;

  /** Takes the picker's keys while it's open; true if it took this one. */
  const onKeyDown = (e: KeyboardEvent): boolean => {
    const n = shown.length;
    if (!n || e.isComposing || e.shiftKey) return false;
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      setPicked({ typed, at: (active + (e.key === "ArrowDown" ? 1 : -1) + n) % n });
    } else if (e.key === "Enter" || e.key === "Tab") {
      const m = shown[active];
      if (m !== undefined) choose(m);
    } else if (e.key === "Escape") {
      setDismissed(typed);
    } else return false;
    e.preventDefault();
    return true;
  };
  return { matches: shown, active, pick: (at: number) => setPicked({ typed, at }), choose, onKeyDown };
}

export type PickerState<T> = ReturnType<typeof usePicker<T>>;

/** The picker's matches as a listbox of rows, the picked one marked (the pointer picks too); focus stays where it is. */
export function PickerList<T>({
  picker,
  listId,
  label,
  className,
  keyOf,
  render,
}: {
  picker: Omit<PickerState<T>, "onKeyDown">;
  listId: string;
  label: string;
  className?: string;
  keyOf: (match: T) => string;
  render: (match: T) => { text: ReactNode; title: string };
}) {
  const { matches, active, pick, choose } = picker;
  if (!matches.length) return null;
  return (
    <div id={listId} className={className ? `ms-picker ${className}` : "ms-picker"} role="listbox" aria-label={label}>
      {matches.map((m, i) => {
        const { text, title } = render(m);
        return (
          <div
            key={keyOf(m)}
            id={`${listId}-${i}`}
            role="option"
            tabIndex={-1}
            aria-selected={i === active}
            ref={i === active ? (el) => el?.scrollIntoView({ block: "nearest" }) : undefined}
            onMouseMove={() => pick(i)}
            // Keeps focus where the typing is.
            onMouseDown={(e) => e.preventDefault()}
          >
            <Row onOpen={() => choose(m)} title={title} selected={i === active}>
              {text}
            </Row>
          </div>
        );
      })}
    </div>
  );
}
