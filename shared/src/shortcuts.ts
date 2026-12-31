import { z } from "zod";

/** The keyboard shortcuts that can be changed (their names and default keys are in web/src/shortcuts). */
export const ShortcutId = z.enum([
  "prevSpace",
  "nextSpace",
  "toggleChildren",
  "focusSidebar",
  "focusComposer",
  "toggleSidebar",
  "jumpToSearch",
  "overlay",
  "pinLeft",
  "pinRight",
  "spaceUp",
  "spaceDown",
]);
export type ShortcutId = z.infer<typeof ShortcutId>;

/** Key combinations such as "Mod+K", where Mod is Ctrl or Cmd. */
export const ShortcutKeys = z.array(z.string().min(1).max(40)).max(8);

/** The shortcuts the user changed, each with all its keys (none turns it off); the rest have their defaults. */
export const Shortcuts = z.partialRecord(ShortcutId, ShortcutKeys);
export type Shortcuts = z.infer<typeof Shortcuts>;

/** One shortcut's change; `null` puts its default back. */
export const ShortcutChange = z.object({ keys: ShortcutKeys.nullable() });
