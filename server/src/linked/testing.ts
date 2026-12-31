import { EventEmitter } from "node:events";
import type { MachineLevel } from "@meatspace/shared";
import type { z } from "zod";
import { makeServer, tmp } from "../chain/testing/server";
import { ClaudeAccounts } from "../claude-accounts/accounts";
import { claudePaths } from "../claude-accounts/paths";
import { Sharing } from "../instructions/sharing";
import { AnswerError } from "../machines/link";
import { askedRoutes, linkRoutes } from "../net/link-socket";
import { linkedAlerts } from "../notify/alerts";
import { Sites } from "../site/sites";
import { Linking } from "./linking";
import { Links } from "./links";
import { Offering } from "./offering";
import { type Channel, Others, type OthersOptions } from "./others";
import { refusedRun } from "./scheduled";
import { Served } from "./served";
import { Taking } from "./taking";

// Meatspaces in one process, linked over stand-ins for the connections: each asks the other's link routes directly.

type App = ReturnType<typeof linkRoutes>;

export const channelTo =
  (app: () => App | undefined): Channel =>
  async (path, schema, init = {}) => {
    const to = app();
    if (!to) throw new Error("not connected");
    const res = await to.request(path, {
      ...(init.method && { method: init.method }),
      ...(init.body !== undefined && { body: init.body as string }),
      ...(init.headers && { headers: init.headers }),
    });
    const body = (await res.json()) as { error?: string };
    if (!res.ok) throw new AnswerError(res.status, body.error ?? "failed");
    return (schema as z.ZodType).parse(body) as never;
  };

/** A server with its links, and a machine "box" that can be given a client. */
export async function meatspace(made: { others: Others }[]) {
  let linking: Linking | undefined;
  const s = makeServer(undefined, undefined, undefined, undefined, {
    describeIdle: false,
    linking: () => linking,
    linkRefuses: (task) => refusedRun(links, s.levels, task),
    happened: (space, event) => links.happened(space, event),
  });
  const dataDir = tmp();
  const links = new Links(dataDir);
  s.levels.links = links;
  links.on("change", (id) => s.levels.tell(links.originOf(id)));
  const claudeDir = tmp();
  const home = tmp();
  const accounts = () => new ClaudeAccounts(claudePaths({}, home, claudeDir));
  const offering = new Offering(claudeDir, () => taking.followed());
  const served = new Served({
    offering,
    lend: () => accounts().lend(),
    links,
    spaces: s.spaces,
    spaceAgents: s.spaceAgents,
    agents: s.agents,
    inbox: s.inbox,
    activity: s.activity,
    descriptions: s.descriptions,
    levels: s.levels,
    around: (id) => new Sites(s.spaces, s.folders).around(id),
  });
  /** What answers over each link to another Meatspace, while it's connected. */
  const channels = new Map<string, () => App | undefined>();
  let box: (() => App | undefined) | undefined;
  const machines: OthersOptions["machines"] = Object.assign(new EventEmitter(), {
    has: (name: string) => name === "box" && !!box,
    connected: (name: string) => name === "box" && !!box,
    wake: () => undefined,
    list: () => (box ? [{ name: "box", connected: true }] : []),
    ask: (_: string, path: string, schema: z.ZodType, init: object = {}) =>
      channelTo(box as () => App)(path.replace("/linked", ""), schema, init),
  }) as never;
  const others = new Others({
    links,
    machines,
    peers: (id) => (channels.get(id)?.() ? channelTo(channels.get(id) as () => App) : undefined),
    spaces: s.spaces,
    spaceAgents: s.spaceAgents,
    inbox: s.inbox,
    descriptions: s.descriptions,
    everyMs: 100_000,
    news: linkedAlerts(s.notifications),
  });
  linking = new Linking({ links, others, served, inbox: s.inbox, levels: s.levels });
  const taking: Taking = new Taking({
    claudeDir,
    configDir: dataDir,
    links,
    channel: (l) => others.channel(l),
    sharing: new Sharing(claudeDir, dataDir),
    offering: () => offering,
    accounts,
    onAccount: () => undefined,
  });
  const me = {
    s,
    dataDir,
    links,
    served,
    others,
    linking,
    taking,
    claudeDir,
    accounts,
    channels,
    /** What another Meatspace's requests over its client reach here. */
    asked: () => askedRoutes(served, () => links.asked()?.id),
    /** Gives the machine "box" a client, on which `app`'s Meatspace answers. */
    async addBox(app: () => App | undefined, level: MachineLevel = "full") {
      const command = tmp();
      const host = { command: ["true"], prefix: ["env"], roots: [command], level: "full" };
      await s.call("/hosts/box", { method: "PUT", body: host });
      await s.call("/hosts/box/level", { method: "PUT", body: { level } });
      box = app;
    },
    inbox: async (session: string) => (await s.inboxOf(session)).filter((e) => e.kind !== "briefing"),
  };
  made.push(me);
  return me;
}

export type Meatspace = Awaited<ReturnType<typeof meatspace>>;

/**
 * A link of its own between two: `a` dials, `b` accepts, and both can ask the other while `up` says so. Returns each
 * side's id of it.
 */
export function link(a: Meatspace, b: Meatspace, nameOnA: string, nameOnB: string) {
  const state = { up: true };
  const key = `ssh-ed25519 ${"A".repeat(43)}`;
  const onA = a.links.add({ name: nameOnA, way: { kind: "dial", command: ["ssh", "there"], key } });
  const onB = b.links.add({ name: nameOnB, way: { kind: "accept", key } });
  a.links.pin(onA.id, b.links.self);
  b.links.pin(onB.id, a.links.self);
  a.channels.set(onA.id, () => (state.up ? linkRoutes(b.served, () => onB.id) : undefined));
  b.channels.set(onB.id, () => (state.up ? linkRoutes(a.served, () => onA.id) : undefined));
  return { onA: onA.id, onB: onB.id, state };
}
