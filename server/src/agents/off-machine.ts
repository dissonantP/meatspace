import { DEFAULT_HOST } from "@meatspace/shared";

/**
 * Which machine something is on, and which of them runs Meatspace (settings.json's `runsOn`). A record (a space, a
 * session) that names no host is on the machine `local`, whichever runs Meatspace; no record at all is the user or
 * Meatspace itself, on its own machine. Where the words came from is kept the other way round, as `fromHost` and `hosts`:
 * named only if another machine's, so what names none is from here.
 */
let meatspace: string = DEFAULT_HOST;

/** Set once, as the server starts. */
export const setMeatspaceHost = (id: string) => {
  meatspace = id;
};

export const meatspaceHost = () => meatspace;

export const isMeatspaceHost = (id: string) => id === meatspace;

/** The machine a record is on. */
export const hostOf = (x?: { host?: string | undefined }): string => (x ? (x.host ?? DEFAULT_HOST) : meatspace);

/** `host` as a record keeps it. */
export const storedHost = (host: string): { host?: string } => (host === DEFAULT_HOST ? {} : { host });

/**
 * Whether something runs on another machine than Meatspace's. What agents there may do is up to its level
 * (MachineLevels). Their ACP peer may be anything, so nothing here reads what a peer says about itself: only the host
 * Meatspace recorded for the session or set on the space.
 */
export const isRemote = (x?: { host?: string | undefined }) => !isMeatspaceHost(hostOf(x));

/** The other machine a record is on, if it is on one: what's kept of where its words came from. */
export const remoteHostOf = (x?: { host?: string | undefined }) => (isRemote(x) ? hostOf(x) : undefined);

/** The other machines among those `placed` on one. */
export const otherHosts = (placed: { host?: string | undefined }[]): string[] => [
  ...new Set(placed.flatMap((x) => remoteHostOf(x) ?? [])),
];

/** An agent as another agent's prompt names it: one on another machine by that machine, never by its peer-chosen title. */
export const agentName = (s: { title: string; host?: string | undefined }) =>
  isRemote(s) ? `an agent on the machine "${hostOf(s)}"` : s.title.replace(/\s+/g, " ");

/** Whether the space, or the agent it has now, is on another machine (the two differ after its host is changed). */
export const spaceIsRemote = (
  spaces: { get(id: string): { settings: { host?: string | undefined } } },
  agents: { ofSpace(id: string): { host?: string | undefined } | undefined },
  id: string,
) => {
  const agent = agents.ofSpace(id);
  return isRemote(spaces.get(id).settings) || (!!agent && isRemote(agent));
};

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
