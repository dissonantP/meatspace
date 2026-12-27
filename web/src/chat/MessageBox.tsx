import {
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
  useEffect,
  useRef,
  useState,
} from "react";
import "./message-box.css";

type Props = {
  label: string;
  placeholder?: string;
  value: string;
  onChange: (value: string) => void;
  /** Ctrl/Cmd-Enter, Enter on a desktop, or a submit button among `children`. */
  onSubmit: () => void;
  onEscape?: () => void;
  /** Takes a key first (e.g. a picker over the box); true if it took it. */
  onKey?: (e: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  onPaste?: (e: ClipboardEvent<HTMLTextAreaElement>) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  /** The text is saved as it's typed, so a reload loses nothing. */
  kept?: boolean;
  /** More attributes for the text, such as the picker it controls. */
  textarea?: Pick<TextareaHTMLAttributes<HTMLTextAreaElement>, "aria-controls" | "aria-activedescendant" | "maxLength">;
  /** What shows in the frame over the text, such as attached files. */
  above?: ReactNode;
  /** Buttons before the text, on its row (e.g. attach). */
  start?: ReactNode;
  /** Buttons after the text, on its row. */
  children: ReactNode;
};

/**
 * A framed message box: what's attached, then one row of the text between its buttons. The text starts
 * one line tall and grows to about 8 lines. On a desktop Enter submits and Shift-Enter adds a line; on a touch screen Enter adds a line and the
 * button submits. Ctrl/Cmd-Enter submits on both.
 */
export function MessageBox({
  label,
  placeholder,
  value,
  onChange,
  onSubmit,
  onEscape,
  onKey,
  onPaste,
  autoFocus,
  kept,
  disabled,
  textarea,
  above,
  start,
  children,
}: Props) {
  // More than one line: the text takes the full width and the buttons move to a row under it. Once so, it
  // stays so until the box is empty, since at full width the text may fit again and the layout would flap.
  const field = useRef<HTMLTextAreaElement>(null);
  const [multi, setMulti] = useState(false);
  useEffect(() => {
    const el = field.current;
    if (!el) return;
    const check = () => {
      if (!value) return setMulti(false);
      const one = Number.parseFloat(getComputedStyle(el).minHeight) || 0;
      if (el.scrollHeight > one + 4) setMulti(true);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value]);
  // On a touch screen a sent message closes the keyboard; the tap itself keeps the focus (see the form's
  // mousedown), so the send goes through first. On a desktop the focus stays.
  const submit = () => {
    onSubmit();
    if (matchMedia("(pointer: coarse)").matches) field.current?.blur();
  };
  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (onKey?.(e)) return;
    if (e.key === "Escape" && onEscape) {
      e.preventDefault();
      onEscape();
    }
    // Ctrl or Cmd with Enter always submits; plain Enter does only where the pointer is fine (checked
    // now, since a convertible's pointer changes), and Shift-Enter always adds a line.
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    const plain = !e.shiftKey && !e.altKey && !matchMedia("(pointer: coarse)").matches;
    if (!(e.ctrlKey || e.metaKey || plain)) return;
    e.preventDefault();
    submit();
  };
  return (
    <form
      className="ms-message-box"
      // A tap on a button must not take the focus off the text: the keyboard would close, the layout move under the
      // finger, and the click be lost. The focus stays until the message is sent.
      onMouseDown={(e) => {
        if ((e.target as Element).closest("button") && document.activeElement instanceof HTMLTextAreaElement)
          e.preventDefault();
      }}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {above}
      <div className="ms-message-box-row" data-multi={multi || undefined}>
        {start}
        <textarea
          {...textarea}
          data-kept={kept || undefined}
          ref={field}
          rows={1}
          aria-label={label}
          placeholder={placeholder}
          value={value}
          disabled={disabled}
          // biome-ignore lint/a11y/noAutofocus: opening a message to edit it puts you in it.
          autoFocus={autoFocus}
          onFocus={(e) => autoFocus && e.currentTarget.setSelectionRange(value.length, value.length)}
          onChange={(e) => onChange(e.currentTarget.value)}
          onKeyDown={keyDown}
          onPaste={onPaste}
        />
        <div className="ms-message-box-end">{children}</div>
      </div>
    </form>
  );
}
