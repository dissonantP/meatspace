import { useEffect, useRef, useState } from "react";
import { IconButton } from "../ui/Icon";
import { MessageBox } from "./MessageBox";

/** Text edited in place in a list, in a message box; Enter on a desktop, Ctrl/Cmd-Enter or Save saves it, Esc or Discard leaves it as it was. */
export function EditBox({
  label,
  text: was,
  placeholder,
  maxLength,
  saving,
  onSave,
  onClose,
}: {
  label: string;
  text: string;
  placeholder?: string;
  maxLength?: number;
  /** A save is on its way: another isn't taken meanwhile. */
  saving?: boolean;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(was);
  const off = !text.trim() || saving;
  const ref = useRef<HTMLDivElement>(null);
  // Its buttons in view, in a list that scrolls.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div ref={ref}>
      <MessageBox
        label={label}
        placeholder={placeholder}
        textarea={{ maxLength }}
        value={text}
        onChange={setText}
        onSubmit={() => !off && onSave(text)}
        onEscape={onClose}
        autoFocus
      >
        <IconButton name="x" label="Discard" className="ghost" onClick={onClose} />
        <IconButton name="check" label="Save" className="primary" type="submit" disabled={off} />
      </MessageBox>
    </div>
  );
}
