import { LINK_LEVEL, type LinkBehind } from "@meatspace/shared";

/** The level of the other side, by what it sends when it syncs. A release from before levels that takes workers is 1. */
export const levelSaid = ({ level, workers }: { level?: number | undefined; workers?: boolean | undefined }) =>
  level ?? (workers === undefined ? 0 : 1);

export function behind(level: number): LinkBehind | undefined {
  if (level === LINK_LEVEL) return undefined;
  return level < LINK_LEVEL ? "them" : "us";
}
