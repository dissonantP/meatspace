import type { TrackerCard } from "@meatspace/shared";
import { patchJson, postJson } from "../api";
import type { MenuItem } from "../ui/Menu";

export const requestUrl = (id: string) => `/api/requests/${encodeURIComponent(id)}`;

/** What the user can do to a card, if anything. `act` does what's done at once, and shows what fails. */
export function cardMenu(
  { id, message, schedule, status, asks }: TrackerCard,
  { act, onEdit, onRemove }: { act: (what: () => Promise<unknown>) => void; onEdit: () => void; onRemove: () => void },
): MenuItem[] | undefined {
  const items: MenuItem[] = [];
  const isOwn = !!(id || message || schedule);
  if (isOwn) items.push({ label: "Edit", icon: "edit", onSelect: onEdit });
  if (id) {
    const done = status === "done";
    items.push({
      label: done ? "Reopen" : "Finish",
      icon: done ? "reset" : "check",
      onSelect: () => act(() => patchJson(requestUrl(id), { done: !done })),
    });
  }
  if (asks) {
    const aside = status === "blocked";
    items.push({
      label: aside ? "Move to Sleeping" : "Bring back",
      icon: aside ? "moon" : "reset",
      onSelect: () => act(() => postJson("/api/requests/aside", { asks, aside })),
    });
  }
  if (isOwn) items.push({ label: "Remove", icon: "trash", danger: true, onSelect: onRemove });
  return items.length ? items : undefined;
}
