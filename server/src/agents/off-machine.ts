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

/**
 * Who said something on another machine, as it's kept with the words: the machine, and the space where there was one
 * (`host/space`), as a space can have a level of its own (MachineLevels). One kept without a space counts at its
 * machine's level. A host's id has no `/`.
 */
export const originOf = (x?: { host?: string | undefined; spaceId?: string | undefined }) =>
  isRemote(x) ? (x?.spaceId ? `${hostOf(x)}/${x.spaceId}` : hostOf(x)) : undefined;

export const readOrigin = (origin: string): { host: string; spaceId: string | undefined } => {
  const [host = "", spaceId] = origin.split("/");
  return { host, spaceId };
};

// Words of another, linked Meatspace (see server/src/linked) are kept as from a host that no setup can name, as a
// host's id has no `~`: `~link.<link>`, then `.limited` for an agent there that may do less than one on its own
// machine, or `.user` for the user there.

export const linkOrigin = (link: string, kind?: "user" | "limited") => `~link.${link}${kind ? `.${kind}` : ""}`;

/**
 * What an origin names: a link, or as kept before links had ids, the Meatspace that added this one's machine (`over`)
 * or the one on the machine `machine`.
 */
export type LinkOrigin =
  | { link: string; kind?: "user" | "limited" | undefined }
  | { over: true; kind?: "limited" | undefined }
  | { machine: string };

export const readLinkOrigin = (host: string): LinkOrigin | undefined => {
  if (host.startsWith("~at.")) return { machine: host.slice("~at.".length) };
  if (host === "~over") return { over: true };
  if (host === "~over.limited") return { over: true, kind: "limited" };
  const [, link, kind] = /^~link\.([a-z0-9]+)(?:\.(user|limited))?$/.exec(host) ?? [];
  return link ? { link, kind: kind as "user" | "limited" | undefined } : undefined;
};
export const isLinkedOrigin = (host: string) => host.startsWith("~");

/** The machine of an origin. */
export const hostIn = (origin: string) => readOrigin(origin).host;

/** Who, of those `placed`, is on another machine. */
export const originsOf = (placed: { host?: string | undefined; spaceId?: string | undefined }[]): string[] => [
  ...new Set(placed.flatMap((x) => originOf(x) ?? [])),
];

/** An agent as another agent's prompt names it: one on another machine by that machine, never by its peer-chosen title. */
export const agentName = (s: { title: string; host?: string | undefined }) => {
  if (!isRemote(s)) return s.title.replace(/\s+/g, " ");
  return isLinkedOrigin(hostOf(s)) ? "an agent of another Meatspace" : `an agent on the machine "${hostOf(s)}"`;
};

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

  /** Whether `allow` would refuse just now; counts nothing. */
  full(key: string): boolean {
    const now = Date.now();
    return (this.seen.get(key) ?? []).filter((t) => now - t < this.windowMs).length >= this.max;
  }

  allow(key: string): boolean {
    const now = Date.now();
    const recent = (this.seen.get(key) ?? []).filter((t) => now - t < this.windowMs);
    const ok = recent.length < this.max;
    this.seen.set(key, ok ? [...recent, now] : recent);
    return ok;
  }
}
