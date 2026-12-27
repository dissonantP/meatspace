import { LOCAL_HOST } from "@meatspace/shared";

/**
 * Whether something runs on another machine than Meatspace's. What agents there may do is up to its level
 * (MachineLevels). Their ACP peer may be anything, so nothing here reads what a peer says about itself: only the host
 * Meatspace recorded for the session or set on the space.
 */
export const isRemote = (x?: { host?: string | undefined }) => (x?.host ?? LOCAL_HOST) !== LOCAL_HOST;

/** The other machines among those `placed` on one. */
export const otherHosts = (placed: { host?: string | undefined }[]): string[] => [
  ...new Set(placed.flatMap((x) => (isRemote(x) ? [x.host as string] : []))),
];

/** An agent as another agent's prompt names it: one on another machine by that machine, never by its peer-chosen title. */
export const agentName = (s: { title: string; host?: string | undefined }) =>
  isRemote(s) ? `an agent on the machine "${s.host}"` : s.title.replace(/\s+/g, " ");

/** Whether the space, or the agent it has now, is on another machine (the two differ after its host is changed). */
export const spaceIsRemote = (
  spaces: { get(id: string): { settings: { host?: string | undefined } } },
  agents: { ofSpace(id: string): { host?: string | undefined } | undefined },
  id: string,
) => isRemote(spaces.get(id).settings) || isRemote(agents.ofSpace(id));

/** At most `max` per key in any `windowMs`: what one other machine can set off here. */
export class RateLimit {
  private readonly seen = new Map<string, number[]>();

  constructor(
    private readonly max = 30,
    private readonly windowMs = 10 * 60_000,
  ) {}

  allow(key: string): boolean {
    const now = Date.now();
    const recent = (this.seen.get(key) ?? []).filter((t) => now - t < this.windowMs);
    const ok = recent.length < this.max;
    this.seen.set(key, ok ? [...recent, now] : recent);
    return ok;
  }
}
