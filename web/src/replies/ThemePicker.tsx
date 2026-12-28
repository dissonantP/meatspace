import type { ReplyTheme } from "@meatspace/shared";
import { Menu } from "../ui/Menu";
import { useReplies, useReplyTheme } from "./store";

export const THEME_NAMES: Record<ReplyTheme, string> = {
  now: "Now",
  board: "Board",
  calm: "Calm",
  zine: "Zine",
  terminal: "Terminal",
  candy: "Candy",
  dials: "Dials",
};

/** The reply theme, switched from the bottom bar: a chip naming the one that's on. */
export function ThemePicker() {
  const { save, error } = useReplies();
  const theme = useReplyTheme();
  return (
    <Menu
      label="Reply theme"
      icon="palette"
      className="ghost ms-statusbar-theme"
      chip={error ? "Not saved" : THEME_NAMES[theme]}
      items={Object.entries(THEME_NAMES).map(([value, label]) => ({
        label,
        checked: value === theme,
        onSelect: () => save({ theme: value as ReplyTheme }),
      }))}
    />
  );
}
