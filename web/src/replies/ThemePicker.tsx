import type { BuiltInTheme } from "@meatspace/shared";
import { useState } from "react";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Menu } from "../ui/Menu";
import { FORMATS } from "./formats";
import { PromptDialog } from "./PromptDialog";
import { useReplies, useReplyTheme } from "./store";

export const THEME_NAMES: Record<BuiltInTheme, string> = {
  now: "Now",
  none: "No theme",
  board: "Board",
  calm: "Calm",
  zine: "Zine",
  terminal: "Terminal",
  candy: "Candy",
  dials: "Dials",
};

/**
 * How replies look and read, set from the bottom bar: the format agents write them in, the theme they're shown in
 * (built in, or made by an agent asked to), and the user's own prompt.
 */
export function ThemePicker() {
  const { replies, save, savePrompt, remove, error } = useReplies();
  const theme = useReplyTheme();
  const [open, setOpen] = useState<"prompt" | "delete">();
  const made = replies?.themes ?? [];
  const current = made.find((t) => t.id === theme);
  const choice = (id: string, label: string) => ({
    group: "Theme",
    stays: true,
    label,
    checked: id === theme,
    onSelect: () => save({ theme: id }),
  });
  return (
    <>
      <Menu
        label="Reply style"
        icon="palette"
        className="ghost ms-statusbar-theme"
        chip={error ? "Not saved" : "Replies"}
        items={[
          {
            group: "Prompt",
            label: replies?.prompt ? "Edit prompt…" : "Add a prompt…",
            onSelect: () => setOpen("prompt"),
          },
          ...FORMATS.map(({ value, label }) => ({
            group: "Format",
            stays: true,
            label,
            checked: value === replies?.format,
            onSelect: () => save({ format: value }),
          })),
          // The ones agents made first: the menu is long on a phone.
          ...made.map((t) => choice(t.id, t.name)),
          ...(current
            ? [{ group: "Theme", label: `Delete ${current.name}…`, danger: true, onSelect: () => setOpen("delete") }]
            : []),
          ...Object.entries(THEME_NAMES).map(([id, label]) => choice(id, label)),
        ]}
      />
      {open === "prompt" && replies && (
        <PromptDialog prompt={replies.prompt} onSave={savePrompt} onClose={() => setOpen(undefined)} />
      )}
      {open === "delete" && current && (
        <ConfirmDelete
          name={current.name}
          onDelete={() => remove(current.id).then(() => setOpen(undefined))}
          onClose={() => setOpen(undefined)}
        />
      )}
    </>
  );
}
