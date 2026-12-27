import type { SpaceTab } from "@meatspace/shared";
import type { IconName } from "../ui/icons";

/** A space's tabs, in the order the strip shows them, with the icon a pin of each shows. */
export const TABS = [
  { value: "chat", label: "Chat", icon: "chat" },
  { value: "tracker", label: "Tasks", icon: "board" },
  { value: "files", label: "Files", icon: "folder" },
  { value: "site", label: "Site", icon: "globe" },
  { value: "terminals", label: "Terminals", icon: "term" },
  { value: "tasks", label: "Workflows", icon: "layers" },
  { value: "subspaces", label: "Subspaces", icon: "spaces" },
  { value: "summary", label: "Summary", icon: "summary" },
] as const satisfies { value: SpaceTab; label: string; icon: IconName }[];

export type TabName = (typeof TABS)[number]["value"];

/** The tab a URL names: the first when it names none (or none that exists). */
export const tabOf = (name?: string): TabName => TABS.find((t) => t.value === name)?.value ?? TABS[0].value;

export const tabInfo = (tab: SpaceTab) => TABS.find((t) => t.value === tab) ?? TABS[0];
