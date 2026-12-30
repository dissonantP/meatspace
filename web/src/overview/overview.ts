import { type Need, Overview } from "@meatspace/shared";
import { createContext, use } from "react";
import { usePolled } from "../usePolled";

/** How often the list is read again: in Admin, where its buttons are, and elsewhere. */
export const OVERVIEW_POLL_MS = { admin: 5000, elsewhere: 15_000 };

const parse = (body: unknown) => Overview.parse(body);

/** What needs the user, kept up to date; the shell reads it once for everything that says it (see OverviewContext). */
export const usePolledOverview = (everyMs: number) => usePolled("/api/overview", parse, everyMs);

export const OverviewContext = createContext<ReturnType<typeof usePolledOverview>>({
  value: undefined,
  error: undefined,
  refresh: () => Promise.resolve(undefined),
});

export const useOverview = () => use(OverviewContext);

/** What is brought up: not what the user chose to leave as it is. */
export const active = (needs: readonly Need[] | undefined) => needs?.filter((n) => !n.dismissed) ?? [];

/** The files a machine's own-versions need would have replaced, as its button has them. */
export function ownFilesOf(needs: readonly Need[] | undefined, machine: string): { take: string[]; all: string[] } {
  const action = needs?.find((n) => n.id === `own-files:${machine}`)?.actions.find((a) => a.do === "use-shared");
  return { take: action?.take ?? [], all: action?.all ?? [] };
}

/** What's said of one machine in its rows: each matter in a few words; nothing while there's none. */
export function useMachineNeeds(name: string): { needs: Need[]; short: string | undefined } {
  const needs = active(useOverview().value?.needs).filter((n) => n.machine === name);
  return { needs, short: needs.map((n) => n.short).join(", ") || undefined };
}

export const needPath = (id: string) => ({ view: "admin" as const, section: "overview", item: id });
