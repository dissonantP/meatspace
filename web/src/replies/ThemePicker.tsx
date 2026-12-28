import type { ReplyTheme } from "@meatspace/shared";
import { Menu } from "../ui/Menu";
import { FORMATS } from "./formats";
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

/** How replies look, set from the bottom bar: the format agents write them in, and the theme they're shown in. */
export function ThemePicker() {
  const { replies, save, error } = useReplies();
  const theme = useReplyTheme();
  return (
    <Menu
      label="Reply style"
      icon="palette"
      className="ghost ms-statusbar-theme"
      chip={error ? "Not saved" : "Replies"}
      items={[
        ...FORMATS.map(({ value, label }) => ({
          group: "Format",
          stays: true,
          label,
          checked: value === replies?.format,
          onSelect: () => save({ format: value }),
        })),
        ...Object.entries(THEME_NAMES).map(([value, label]) => ({
          group: "Theme",
          stays: true,
          label,
          checked: value === theme,
          onSelect: () => save({ theme: value as ReplyTheme }),
        })),
      ]}
    />
  );
}
