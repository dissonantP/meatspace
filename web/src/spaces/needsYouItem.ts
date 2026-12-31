import type { MenuItem } from "../ui/Menu";

/** The ⋯ item that sets or clears a space's "needs you" mark. */
export const needsYouItem = (marked: boolean | undefined, set: (marked: boolean) => void): MenuItem => ({
  label: marked ? "Clear needs you" : "Needs you",
  icon: "alert",
  onSelect: () => set(!marked),
});
