import type { ShortcutId, Shortcuts } from "@meatspace/shared";
import { comboOf, isPlain, type Press } from "./keys";

/**
 * One of the App's shortcuts: what it does and its default keys. One with an `id` can be changed; the rest are
 * fixed. A feature that adds a shortcut adds it here (a changeable one's id goes in shared/src/shortcuts.ts).
 */
export type Shortcut = { id?: ShortcutId; label: string; keys: string[] };

export const SHORTCUTS: Shortcut[] = [
  { id: "prevSpace", label: "Previous space", keys: ["Alt+ArrowUp"] },
  { id: "nextSpace", label: "Next space", keys: ["Alt+ArrowDown"] },
  { id: "toggleChildren", label: "Show or hide subspaces", keys: ["Alt+Enter"] },
  { id: "focusSidebar", label: "Focus the sidebar", keys: ["Alt+\\"] },
  { id: "focusComposer", label: "Type a message", keys: ["Alt+/"] },
  { id: "toggleSidebar", label: "Show or hide the sidebar", keys: ["Mod+B", "Mod+\\"] },
  { id: "jumpToSearch", label: "Jump to space", keys: ["Mod+K"] },
  { id: "overlay", label: "Keyboard shortcuts", keys: ["?", "Mod+?"] },
  { id: "pinLeft", label: "Move pin left", keys: ["Alt+Shift+ArrowLeft"] },
  { id: "pinRight", label: "Move pin right", keys: ["Alt+Shift+ArrowRight"] },
  { id: "spaceUp", label: "Move space up", keys: ["Alt+Shift+ArrowUp"] },
  { id: "spaceDown", label: "Move space down", keys: ["Alt+Shift+ArrowDown"] },
  { label: "Close dialog or menu", keys: ["Escape"] },
  {
    label: "Text size (last clicked area)",
    keys: ["Mod++", "Mod+-"],
  },
  { label: "Reset its text size", keys: ["Mod+0"] },
  { label: "Send", keys: ["Enter"] },
  { label: "New line", keys: ["Shift+Enter"] },
  { label: "Commands and skills", keys: ["/"] },
];

/** The user's own keys, for the ones they changed (see store.ts). */
let changed: Shortcuts = {};
/** Set while the editor waits for new keys, when pressing them must do nothing else. */
let recording = false;

export const setChangedShortcuts = (next: Shortcuts) => {
  changed = next;
};
export const setRecording = (on: boolean) => {
  recording = on;
};

/** A shortcut's keys now. */
export const keysOf = (shortcut: Shortcut, overrides: Shortcuts = changed): string[] =>
  (shortcut.id && overrides[shortcut.id]) || shortcut.keys;

export const keysFor = (id: ShortcutId, overrides: Shortcuts = changed): string[] =>
  overrides[id] ?? SHORTCUTS.find((s) => s.id === id)?.keys ?? [];

/** The other shortcuts that use `combo` too. */
export const clashes = (shortcut: Shortcut, combo: string, overrides: Shortcuts): Shortcut[] =>
  SHORTCUTS.filter((s) => s !== shortcut && keysOf(s, overrides).includes(combo));

/** Whether keys pressed in `target` are typing, such as a field, the composer or the terminal. */
function isTyping(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

/** Whether an event is in the terminal, which keeps its own keys. */
export const inTerminal = (e: Event) => e.target instanceof Element && e.target.closest(".terminal-host") !== null;

/**
 * Whether a key press is a shortcut's. Never in the terminal; keys that are typed text not in a field; and Ctrl-B
 * (Cmd-B) not in rich text editors, where it means bold.
 */
export function matches(e: KeyboardEvent & Press, id: ShortcutId): boolean {
  const combo = comboOf(e);
  if (!combo || recording || e.defaultPrevented || inTerminal(e) || !keysFor(id).includes(combo)) return false;
  if (combo === "Mod+B" && e.target instanceof HTMLElement && e.target.isContentEditable) return false;
  return !(isPlain(combo) && isTyping(e.target));
}

/** Whether a press holds Ctrl, Cmd or Alt and is some shortcut's: one to pass on from a page inside the App. */
export function isGlobal(e: Press): boolean {
  const combo = comboOf(e);
  return !!combo && !isPlain(combo) && SHORTCUTS.some((s) => s.id && keysOf(s).includes(combo));
}
