import { LOCAL_HOST } from "@meatspace/shared";

/**
 * The rule across machines: through Meatspace an agent acts only on its own, and to another it can only send messages
 * and, while the user's setting allows it, make spaces with agents (spaces/across-machines.ts). Agents on other hosts
 * are untrusted (their ACP peer may be anything), so nothing here reads what a peer says about itself: only the host
 * Meatspace recorded for the session or set on the space.
 */
export const isRemote = (x?: { host?: string | undefined }) => (x?.host ?? LOCAL_HOST) !== LOCAL_HOST;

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
