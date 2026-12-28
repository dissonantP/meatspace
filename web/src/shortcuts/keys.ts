/** Key combinations as text, such as "Mod+Shift+K": how a key press is named, and how a name is shown. */

/** The keys of the US layout's punctuation, by physical key. */
const CODE_KEYS: Partial<Record<string, string>> = {
  Backslash: "\\",
  Slash: "/",
  Period: ".",
  Comma: ",",
  Semicolon: ";",
  Quote: "'",
  BracketLeft: "[",
  BracketRight: "]",
  Minus: "-",
  Equal: "=",
  Backquote: "`",
};

const MODIFIERS = ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"];

export type Press = Pick<KeyboardEvent, "key" | "code" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">;

/**
 * The physical key's name, for when the typed character can't name it: Alt changes it on a Mac (Option), and a
 * non-Latin layout types letters that no shortcut is written with.
 */
function physicalKey(e: Press): string | undefined {
  const typed = e.key.length === 1 || e.key === "Dead";
  // A letter the layout typed is the shortcut's, wherever its key is (AZERTY, Dvorak).
  if (!typed || /^[a-z]$/i.test(e.key)) return undefined;
  const nonLatin = e.key.length === 1 && e.key.charCodeAt(0) > 127;
  if (!e.altKey && !nonLatin && e.key !== "Dead") return undefined;
  const plain = /^(?:Key|Digit)(.)$/.exec(e.code)?.[1];
  return plain ?? (e.altKey || e.key === "Dead" ? CODE_KEYS[e.code] : undefined);
}

/**
 * The combination a press is, or nothing for a modifier on its own. A symbol is named by the character typed, so
 * it holds on every layout, and Shift isn't part of it: which symbols need Shift differs between layouts.
 */
export function comboOf(e: Press): string | undefined {
  if (MODIFIERS.includes(e.key)) return undefined;
  const physical = physicalKey(e);
  const key = physical ?? (e.key === " " ? "Space" : e.key.length === 1 ? e.key.toUpperCase() : e.key);
  const symbol = !physical && key.length === 1 && key.toLowerCase() === key && !/\d/.test(key);
  const parts = [(e.ctrlKey || e.metaKey) && "Mod", e.altKey && "Alt", e.shiftKey && !symbol && "Shift", key];
  return parts.filter(Boolean).join("+");
}

/** Whether a combination is typed text: neither Ctrl, Cmd nor Alt is held. */
export const isPlain = (combo: string) => !/(^|\+)(Mod|Alt)\+/.test(combo);

/** Whether a combination can be a shortcut: without Ctrl, Cmd or Alt only a character or a function key can. */
export const assignable = (combo: string) => !isPlain(combo) || /^(Shift\+)?(.|F\d+)$/.test(combo);

const NAMES: Partial<Record<string, string>> = {
  ArrowUp: "↑",
  ArrowDown: "↓",
  ArrowLeft: "←",
  ArrowRight: "→",
  Escape: "Esc",
  "-": "−",
};

const isMac = () => typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** A combination as a keycap shows it. */
export function keyLabel(combo: string): string {
  // The key itself may be "+".
  const parts = combo.split(/\+(?=.)/);
  const key = parts.pop() ?? "";
  // Cmd with ? is the Mac's own help search, so it's shown with Ctrl, which works.
  const mod = isMac() && key !== "?" ? "⌘" : "Ctrl";
  // Every layout with Ctrl ? needs Shift for it, and saying so is how it's found.
  if (key === "?" && parts.length) parts.push("Shift");
  const shown = parts.map((p) => (p === "Mod" ? mod : p === "Alt" && isMac() ? "Option" : p));
  return [...shown, NAMES[key] ?? key].join(" ");
}
