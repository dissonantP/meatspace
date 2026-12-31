import { type FormEvent, type KeyboardEvent, type MouseEvent, type ReactNode, useEffect, useId, useRef } from "react";
import "./dialog.css";

const FOCUSABLE =
  ":is(button:enabled, input:enabled, select:enabled, textarea:enabled, a[href], [tabindex]):not([tabindex='-1'])";

/**
 * Submits `onSubmit` only once every field in the form is valid; otherwise each invalid field marks
 * itself (its `invalid` event) and the first one gets focus. Give the form `noValidate`, so the
 * browser shows no message of its own.
 */
function submitIfValid(e: FormEvent<HTMLFormElement>, onSubmit: () => void) {
  e.preventDefault();
  const form = e.currentTarget;
  if (form.checkValidity()) onSubmit();
  else form.querySelector<HTMLElement>(":is(input, select, textarea):invalid")?.focus();
}

/** Wraps Tab from the last control to the first and back, since a modal dialog alone lets it reach the browser's own UI. */
function trapTab(e: KeyboardEvent<HTMLElement>) {
  // A dialog opened from inside this one traps its own Tab.
  if (e.key !== "Tab" || (e.target as Element).closest("dialog") !== e.currentTarget) return;
  const controls = [...e.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.checkVisibility());
  const edge = e.shiftKey ? controls[0] : controls.at(-1);
  if (document.activeElement !== edge) return;
  e.preventDefault();
  (e.shiftKey ? controls.at(-1) : controls[0])?.focus();
}

/** A dialog that does something: Cancel and its primary button. */
type ActionProps = {
  /** The primary button's label; it submits the dialog once its fields are valid, and so does Enter in a field. */
  primary: string;
  onPrimary: () => void;
  /** Makes the primary the filled danger button, for destructive actions such as Delete. */
  danger?: boolean;
  primaryDisabled?: boolean;
};

/** A dialog that only shows something has no primary: its footer is a single Close. */
type ShowProps = { [K in keyof ActionProps]?: never };

/** The footer's buttons, for a dialog that only sometimes has a primary. */
export type DialogAction = ActionProps | ShowProps;

export type DialogProps = {
  title: string;
  children: ReactNode;
  /** More for the footer, after its buttons: e.g. Delete and a Saved mark on a dialog that saves as you type. */
  footer?: ReactNode;
  /** A narrower dialog, for a short list such as the keyboard shortcuts. */
  narrow?: boolean;
  /** A wider dialog where the screen has the room, for one with long text to read or write. */
  wide?: boolean;
  /** What the button that closes it says, where Cancel or Close wouldn't say what happens. */
  closeLabel?: string;
  /** Leaves Esc and a click on the overlay without effect, so only its buttons close it: something would be lost. */
  keepOpen?: boolean;
  /** Against the right edge with nothing dimmed, where the screen has the room: what it changes shows beside it. */
  docked?: boolean;
  onClose: () => void;
} & DialogAction;

/**
 * A modal dialog: title, body, and a footer with Cancel then the primary button, or just Close when it has
 * no primary. It opens when it mounts and closes when it unmounts. Esc, a click on the overlay and
 * Cancel or Close call `onClose`; focus stays inside while it's open and returns to what had it before. Render a dialog opened from inside
 * another outside the outer one's children, since a form can't sit inside a form.
 */
export function Dialog({
  title,
  children,
  footer,
  narrow,
  wide,
  closeLabel,
  keepOpen,
  docked,
  primary,
  onPrimary,
  danger,
  primaryDisabled,
  onClose,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // Whether the press that ends in a click started on the overlay, so a drag out of a field doesn't close it.
  const pressedOverlay = useRef(false);
  const onOverlay = (e: MouseEvent) => e.target === e.currentTarget;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener = document.activeElement;
    dialog.showModal();
    return () => {
      dialog.close();
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  // Stopped at the key, as a browser closes a dialog on a second Esc whatever the cancel event says; on the
  // document, as focus is on the body once what had it is disabled. A dialog opened from this one keeps its own Esc.
  useEffect(() => {
    if (!keepOpen) return;
    const stop = (e: globalThis.KeyboardEvent) => {
      const at = e.target as Node;
      if (e.key === "Escape" && (at === document.body || ref.current?.contains(at))) e.preventDefault();
    };
    document.addEventListener("keydown", stop, true);
    return () => document.removeEventListener("keydown", stop, true);
  }, [keepOpen]);

  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.stopPropagation();
    if (onPrimary) submitIfValid(e, onPrimary);
    else e.preventDefault();
  };

  return (
    <dialog
      ref={ref}
      className={`ms-dialog${narrow ? " narrow" : wide ? " wide" : ""}${docked ? " docked" : ""}`}
      aria-labelledby={titleId}
      onKeyDown={trapTab}
      onCancel={(e) => {
        e.preventDefault();
        if (!keepOpen) onClose();
      }}
      // The form fills the dialog, so a press on the dialog itself is on the overlay around it.
      onMouseDown={(e) => {
        pressedOverlay.current = onOverlay(e);
      }}
      onClick={(e) => !keepOpen && pressedOverlay.current && onOverlay(e) && onClose()}
    >
      <form noValidate onSubmit={submit}>
        <h2 id={titleId}>{title}</h2>
        <div className="ms-dialog-body">{children}</div>
        <footer>
          <button type="button" className="ms-dialog-close" onClick={onClose}>
            {closeLabel ?? (primary ? "Cancel" : "Close")}
          </button>
          {primary && (
            <button type="submit" className={danger ? "danger" : "primary"} disabled={primaryDisabled}>
              {primary}
            </button>
          )}
          {footer}
        </footer>
      </form>
    </dialog>
  );
}
