import {
  type ChangeEvent,
  type CSSProperties,
  type InputHTMLAttributes,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Glyph } from "./Icon";
import { treeKey, useTree } from "./tree";
import "./field.css";

type FieldProps = {
  label: string;
  id: string;
  /** Beside the label, e.g. an info card. */
  aside?: ReactNode;
  /** What to enter or what it does, under the control, which names it `id`-hint as its description. */
  hint?: string;
  children: ReactNode;
};

/** A label above its control (`id`); the label itself is `id`-label. */
export function Field({ label, id, aside, hint, children }: FieldProps) {
  const labelEl = (
    <label htmlFor={id} id={`${id}-label`}>
      {label}
    </label>
  );
  return (
    <div className="ms-field">
      {aside ? (
        <div className="ms-field-label">
          {labelEl}
          {aside}
        </div>
      ) : (
        labelEl
      )}
      {children}
      {hint && <FieldHint id={id}>{hint}</FieldHint>}
    </div>
  );
}

/** The hint under the control `id`, which the control names as its description. */
export const FieldHint = ({ id, children }: { id: string; children: ReactNode }) => (
  <span className="ms-field-hint" id={`${id}-hint`}>
    {children}
  </span>
);

/** The ids that describe a field's control: those of the hint and error it has. */
export const describedBy = (id: string, hint?: string, error?: string) =>
  [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(" ") || undefined;

/** Why the control `id` is invalid, under it; empty while it's fine, keeping the line. */
export const FieldError = ({ id, error }: { id: string; error: string | undefined }) => (
  <span className="ms-field-error" id={`${id}-error`}>
    {error}
  </span>
);

type TextFieldProps = Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "onInvalid" | "aria-invalid"> & {
  label: string;
  /** Beside the label, e.g. an info card. */
  aside?: ReactNode;
  /** What to enter or what it does, under the input. */
  hint?: string;
  /** Shows the invalid mark whatever the field's own validity. */
  invalid?: boolean;
  /**
   * Why it's invalid, under it; marks it invalid too. A field given this prop at all keeps the line
   * for it, so whatever is below doesn't move as it comes and goes.
   */
  error?: string | undefined;
};

/**
 * A labelled single-line input. It shows the invalid mark while `invalid`, and once a submit finds it
 * invalid until it's fixed.
 */
export function TextField(props: TextFieldProps) {
  const { label, aside, hint, invalid: rejected, error, onChange, ...input } = props;
  const id = useId();
  const [invalid, setInvalid] = useState(false);
  const change = (e: ChangeEvent<HTMLInputElement>) => {
    if (invalid && e.currentTarget.validity.valid) setInvalid(false);
    onChange?.(e);
  };
  return (
    <Field label={label} id={id} aside={aside} hint={hint}>
      <input
        {...input}
        id={id}
        aria-invalid={rejected || !!error || invalid || undefined}
        aria-describedby={describedBy(id, hint, error)}
        onChange={change}
        onInvalid={() => setInvalid(true)}
      />
      {"error" in props && <FieldError id={id} error={error} />}
    </Field>
  );
}

type TextAreaProps = Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, "id"> & {
  label: string;
  /** Beside the label, e.g. an info card. */
  aside?: ReactNode;
  /** What to enter or what it does, under the box. */
  hint?: string;
  /** In the monospace font, for text kept exactly as typed, such as instructions. */
  mono?: boolean;
  /** As TextField's `error`. */
  error?: string | undefined;
};

/** A labelled multi-line input. */
export function TextArea(props: TextAreaProps) {
  const { label, aside, hint, mono, className, error, ...textarea } = props;
  const id = useId();
  return (
    <Field label={label} id={id} aside={aside} hint={hint}>
      <textarea
        {...textarea}
        id={id}
        aria-invalid={!!error || undefined}
        aria-describedby={describedBy(id, hint, error)}
        className={[mono && "ms-mono", className].filter(Boolean).join(" ") || undefined}
      />
      {"error" in props && <FieldError id={id} error={error} />}
    </Field>
  );
}

/**
 * A choice; a disabled one shows but can't be picked. Options with a `depth` are a tree, listed in order, which a
 * select's list opens closed but for what holds the value.
 */
export type Option = {
  value: string;
  label: string;
  disabled?: boolean;
  depth?: number;
  /** Not part of the tree, such as "None" above one: it always shows, and doesn't count among the top nodes. */
  apart?: boolean;
};
/** A radio option, with what picking it means under its label. */
type RadioOption = Option & { about?: string };

/** The options, with `value` added when it isn't one of them (a role that no longer loads, say). */
export const withValue = (
  options: Option[],
  value: string,
  extra: Omit<Option, "value"> = { label: value },
): Option[] => (options.some((o) => o.value === value) ? options : [...options, { value, ...extra }]);

/** A labelled choice of one of `options`. */
type ChoiceProps = { label: string; options: readonly Option[]; value: string; onChange: (value: string) => void };

/** A labelled select (see SelectControl). */
export function Select({ label, aside, hint, ...control }: ChoiceProps & { aside?: ReactNode; hint?: string }) {
  const id = useId();
  return (
    <Field label={label} id={id} aside={aside} hint={hint}>
      <SelectControl id={id} {...control} describedBy={describedBy(id, hint)} />
    </Field>
  );
}

/** How long after a letter the next one still adds to what's being looked for. */
const TYPING_MS = 700;

/** The first option after `from` (or at it, once more than a letter is typed) that starts with `typed`, else has it. */
export function findOption(options: readonly Option[], from: number, typed: string): Option | undefined {
  const start = typed.length > 1 ? from : from + 1;
  const around = [...options.slice(start), ...options.slice(0, start)].filter((o) => !o.disabled);
  const wanted = typed.toLowerCase();
  return (
    around.find((o) => o.label.toLowerCase().startsWith(wanted)) ??
    around.find((o) => o.label.toLowerCase().includes(wanted))
  );
}

/**
 * A select with our own list rather than the browser's: a combobox button (`id`, labelled by the
 * Field's `id`-label) that opens a listbox popover anchored under it, or a tree one when options have
 * a depth. Arrows, Home and End move through the list, Left and Right close and open a tree's node,
 * typing goes to a matching option wherever it is, Enter or Space picks, Esc closes; focus stays on
 * the button throughout.
 */
export function SelectControl({
  id,
  label,
  options,
  value,
  onChange,
  describedBy,
}: Omit<ChoiceProps, "label"> & {
  id: string;
  /** Its name, where no Field's label gives it one. */
  label?: string;
  describedBy?: string | undefined;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(value);
  const typed = useRef({ text: "", at: 0 });
  const isTree = options.some((o) => o.depth);
  const tree = useTree(options.filter((o) => !o.apart).map((o) => ({ id: o.value, depth: o.depth ?? 0 })));
  const shown = options.filter((o) => o.apart || tree.shown.has(o.value));
  const at = Math.max(
    shown.findIndex((o) => o.value === active),
    0,
  );
  const current = shown[at];
  const optionId = (o: Option) => `${id}-${options.indexOf(o)}`;
  const currentId = current && optionId(current);

  useEffect(() => {
    if (open && currentId) document.getElementById(currentId)?.scrollIntoView({ block: "nearest" });
  }, [open, currentId]);

  const pick = (option: Option | undefined) => {
    if (option?.disabled) return;
    if (option) onChange(option.value);
    list.current?.hidePopover();
  };

  /** Takes a letter of what's being looked for; false for any other key. */
  const type = ({ key, ctrlKey, metaKey, altKey, timeStamp }: KeyboardEvent) => {
    const going = timeStamp - typed.current.at < TYPING_MS ? typed.current.text : "";
    // Space picks, unless it's inside a name being typed.
    if (key.length !== 1 || ctrlKey || metaKey || altKey || (key === " " && !going)) return false;
    typed.current = { text: going + key, at: timeStamp };
    const found = findOption(options, current ? options.indexOf(current) : 0, typed.current.text);
    if (found) {
      tree.show(found.value);
      setActive(found.value);
    }
    return true;
  };

  /** Left and Right in a tree: close or open the node, else go out to its parent or into it. */
  const across = (e: KeyboardEvent) => {
    if (!isTree || !current || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return false;
    const node = current.value;
    if (treeKey(e, tree.open(node), (to) => tree.setOpen(node, to))) return true;
    const next = e.key === "ArrowLeft" ? tree.parents.get(node) : tree.open(node) ? shown[at + 1]?.value : undefined;
    if (next !== undefined) setActive(next);
    e.preventDefault();
    return true;
  };

  const keyDown = (e: KeyboardEvent) => {
    const last = shown.length - 1;
    const move: Partial<Record<string, number>> = {
      ArrowDown: Math.min(at + 1, last),
      ArrowUp: Math.max(at - 1, 0),
      Home: 0,
      End: last,
    };
    const to = move[e.key];
    if (!open) {
      if (!["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) return;
      list.current?.showPopover();
    } else if (to !== undefined) setActive(shown[to]?.value ?? active);
    else if (!across(e) && !type(e)) {
      if (e.key === "Enter" || e.key === " ") pick(current);
      else if (e.key === "Escape") list.current?.hidePopover();
      else return;
    }
    // Keeps the button's own click from toggling the list again, and Esc from closing a dialog.
    e.preventDefault();
    e.stopPropagation();
  };

  /** The arrow of a tree's option: a press on it opens or closes, without picking. */
  const caret = (o: Option) => {
    const isOpen = tree.open(o.value);
    if (isOpen === undefined) return <span className="ms-tree-caret" />;
    return (
      // The keys are Left and Right on the combobox.
      // biome-ignore lint/a11y/useKeyWithClickEvents: see above
      // biome-ignore lint/a11y/noStaticElementInteractions: see above
      <span
        className="ms-tree-caret"
        aria-hidden="true"
        title={`${isOpen ? "Collapse" : "Expand"} ${o.label}`}
        onClick={(e) => {
          e.stopPropagation();
          setActive(o.value);
          tree.setOpen(o.value, !isOpen);
        }}
      >
        <Glyph name={isOpen ? "down" : "right"} />
      </span>
    );
  };

  return (
    <>
      <button
        type="button"
        id={id}
        className="ms-select"
        role="combobox"
        aria-label={label}
        aria-describedby={describedBy}
        aria-haspopup={isTree ? "tree" : "listbox"}
        aria-expanded={open}
        aria-controls={`${id}-list`}
        aria-activedescendant={open ? currentId : undefined}
        popoverTarget={`${id}-list`}
        style={{ anchorName: `--${CSS.escape(id)}` }}
        onKeyDown={keyDown}
        // Tab or a click elsewhere closes the list; a press on an option keeps focus here (see below).
        onBlur={() => list.current?.hidePopover()}
      >
        <span>{options.find((o) => o.value === value)?.label}</span>
        <Glyph name="down" />
      </button>
      {/* A listbox or a tree, which the lint can't tell from the expression. */}
      {/* biome-ignore lint/a11y/noStaticElementInteractions: see above */}
      {/* biome-ignore lint/a11y/useAriaPropsSupportedByRole: see above */}
      <div
        ref={list}
        id={`${id}-list`}
        role={isTree ? "tree" : "listbox"}
        aria-labelledby={`${id}-label`}
        popover="auto"
        className="ms-select-list"
        style={{ positionAnchor: `--${CSS.escape(id)}` }}
        // Before, not after: the toggle event comes a task later, so keys pressed right after opening would miss it.
        onBeforeToggle={(e) => {
          const nowOpen = e.newState === "open";
          setOpen(nowOpen);
          if (!nowOpen) return;
          tree.reset([value]);
          setActive(value);
          typed.current = { text: "", at: 0 };
        }}
        // A press on an option would otherwise take focus off the button.
        onMouseDown={(e) => e.preventDefault()}
      >
        {shown.map((o) => (
          // The combobox button takes the keys; options only show which one is active. The role is an option's
          // or, in a tree, a treeitem's, which the lint can't tell from the expression.
          // biome-ignore lint/a11y/useKeyWithClickEvents: see above
          // biome-ignore lint/a11y/noStaticElementInteractions: see above
          // biome-ignore lint/a11y/useAriaPropsSupportedByRole: see above
          <div
            key={o.value}
            tabIndex={-1}
            id={optionId(o)}
            role={isTree ? "treeitem" : "option"}
            aria-level={isTree ? (o.depth ?? 0) + 1 : undefined}
            aria-expanded={isTree ? tree.open(o.value) : undefined}
            aria-selected={o.value === value}
            aria-disabled={o.disabled || undefined}
            className={o === current ? "active" : undefined}
            style={o.depth ? ({ "--depth": o.depth } as CSSProperties) : undefined}
            onPointerMove={() => setActive(o.value)}
            onClick={() => pick(o)}
          >
            {isTree && caret(o)}
            <span title={o.label}>{o.label}</span>
          </div>
        ))}
      </div>
    </>
  );
}

/** A labelled group of radio options, each a bordered box that lights up when chosen. */
export function RadioOptions({
  label,
  options,
  value,
  onChange,
  stacked,
}: Omit<ChoiceProps, "options"> & { options: readonly RadioOption[]; stacked?: boolean }) {
  const name = useId();
  return (
    <fieldset className="ms-field ms-radios">
      <legend>{label}</legend>
      <div className={stacked ? "ms-radio-opts ms-radio-stacked" : "ms-radio-opts"}>
        {options.map((o) => (
          <label key={o.value} className="ms-radio-opt">
            <input
              type="radio"
              name={name}
              value={o.value}
              checked={o.value === value}
              onChange={() => onChange(o.value)}
            />
            {o.about ? (
              <span className="ms-radio-text">
                {o.label}
                <small>{o.about}</small>
              </span>
            ) : (
              o.label
            )}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

type SwitchProps = {
  label: string;
  /** What it does, under the label. */
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
};

/** An on/off switch with its label after it; bigger on touch screens. */
export function Switch({ label, hint, checked, onChange }: SwitchProps) {
  const id = useId();
  return (
    <label className="ms-switch-row">
      <input
        type="checkbox"
        role="switch"
        className="ms-switch"
        checked={checked}
        aria-checked={checked}
        aria-label={hint && label}
        aria-describedby={hint && `${id}-hint`}
        onChange={(e) => onChange(e.currentTarget.checked)}
      />
      {hint ? (
        <span className="ms-switch-text">
          {label}
          <small id={`${id}-hint`}>{hint}</small>
        </span>
      ) : (
        label
      )}
    </label>
  );
}
