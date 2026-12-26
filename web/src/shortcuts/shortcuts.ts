/** One row of the shortcuts list: what it does and the keys, each key combination a list of key names. */
export type Shortcut = { label: string; keys: string[][] };

/** The App's keyboard shortcuts, as the overlay lists them. A feature that adds one adds its row here. */
export const SHORTCUTS: Shortcut[] = [
  { label: "Keyboard shortcuts", keys: [["?"]] },
  { label: "Jump to space", keys: [["Ctrl", "K"]] },
  {
    label: "Toggle spaces sidebar",
    keys: [
      ["Ctrl", "B"],
      ["Ctrl", "\\"],
    ],
  },
  { label: "Close dialog or menu", keys: [["Esc"]] },
  {
    label: "Text size of the content, or of the menus and tabs, whichever you last clicked",
    keys: [
      ["Ctrl", "+"],
      ["Ctrl", "−"],
    ],
  },
  { label: "Reset its text size", keys: [["Ctrl", "0"]] },
  { label: "Send", keys: [["Enter"]] },
  { label: "New line", keys: [["Shift", "Enter"]] },
  { label: "Commands and skills", keys: [["/"]] },
];

/** Whether keys pressed in `target` are typing, such as a field, the composer or the terminal. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/** Whether a key press toggles the shortcuts overlay: a plain ? outside a text field. */
export function togglesShortcuts(e: KeyboardEvent): boolean {
  return e.key === "?" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.defaultPrevented && !isTyping(e.target);
}

/** Whether an event is in the terminal, which keeps its own keys. */
export const inTerminal = (e: Event) => e.target instanceof Element && e.target.closest(".terminal-host") !== null;

/** Whether a key press jumps to the navigator's search: Ctrl-K (Cmd-K) anywhere but the terminal or a dialog. */
export function jumpsToSearch(e: KeyboardEvent): boolean {
  return (
    (e.ctrlKey || e.metaKey) &&
    e.key.toLowerCase() === "k" &&
    !e.altKey &&
    !e.shiftKey &&
    !e.defaultPrevented &&
    !inTerminal(e) &&
    !document.querySelector("dialog[open]")
  );
}

/**
 * Whether a key press toggles the spaces sidebar: Ctrl-\\ (Cmd-\\) anywhere but the terminal, and Ctrl-B (Cmd-B) too except
 * also in rich text editors, where it means bold.
 */
export function togglesSidebar(e: KeyboardEvent): boolean {
  if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.defaultPrevented || inTerminal(e)) return false;
  if (e.key === "\\") return true;
  return e.key.toLowerCase() === "b" && !(e.target instanceof HTMLElement && e.target.isContentEditable);
}
