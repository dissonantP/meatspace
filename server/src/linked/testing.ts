import { EventEmitter } from "node:events";
import type { MachineLevel } from "@meatspace/shared";
import type { z } from "zod";
import { meatspaceHost } from "../agents/off-machine";
import { makeServer, tmp } from "../chain/testing/server";
import { ClaudeAccounts } from "../claude-accounts/accounts";
import { claudePaths } from "../claude-accounts/paths";
import { spaceReader } from "../flows/session";
import { Giving } from "../handover/giving";
import { Library, usedIn } from "../handover/library";
import type { Stores } from "../handover/stores";
import { HandoverTaker } from "../handover/taking";
import { Sharing } from "../instructions/sharing";
import { AnswerError } from "../machines/link";
import { askedRoutes, linkRoutes } from "../net/link-socket";
import { behindAlerts, linkedAlerts } from "../notify/alerts";
import { statusesOf } from "../requests/board";
import { Sites } from "../site/sites";
import { deleteSpace } from "../spaces/routes";
import { Linking } from "./linking";
import { Links } from "./links";
import { Offering } from "./offering";
import { type Channel, Others, type OthersOptions } from "./others";
import { refusedRun } from "./scheduled";
import { Served } from "./served";
import { Taking } from "./taking";
import { LinkedWorkers } from "./workers";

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
    happened: (space, ...events) => links.happened(space, ...events),
  });
  const dataDir = tmp();
  const links = new Links(dataDir);
  s.levels.links = links;
  links.on("change", (id) => s.levels.tell(links.originOf(id)));
  links.on("behind", behindAlerts(s.notifications.notifier));
  const claudeDir = tmp();
  const home = tmp();
  const accounts = () => new ClaudeAccounts(claudePaths({}, home, claudeDir));
  const offering = new Offering(claudeDir, () => taking.followed());
  const workers = new LinkedWorkers({
    links,
    spaces: s.spaces,
    folders: s.folders,
    resolveFolder: (path) => s.agents.resolveFolder(path, meatspaceHost()),
    spaceAgents: s.spaceAgents,
    inbox: s.inbox,
    roles: s.roles,
    tracker: s.tracker,
    levels: s.levels,
    setting: () => s.agentsAcross.get(),
    notRemove: async () => undefined,
    remove: (id) =>
      deleteSpace(
        { spaces: s.spaces, folders: s.folders, onDeleted: async (ids) => void (await s.spaceAgents.end(ids)) },
        id,
      ),
    standings: () => {
      const { tracker, spaces, spaceAgents, agents, inbox } = s;
      return statusesOf({ tracker, spaces, spaceAgents, agents, inbox });
    },
  });
  const handoverStores: Stores = {
    library: new Library({
      flows: s.flows,
      roles: s.roles,
      usedBy: usedIn({
        flows: s.flows,
        spaces: s.spaces,
        sessions: s.registry,
        inbox: s.inbox,
        tasks: () => s.tasks.list(),
      }),
      reader: (space) => spaceReader(s.levels, s.spaces, s.agents, space),
    }),
    spaces: s.spaces,
    sessions: s.registry,
    activity: s.activity,
    requests: s.tracker,
    closures: { handover: () => s.briefings.closedState() },
    tasks: s.tasks,
    subscriptions: s.subscriptions,
    updates: s.updates,
    uses: s.flows.uses,
    follows: s.flows.follows,
    descriptions: s.descriptions,
    summaries: s.spaceSummaries,
    senders: s.notifications.store,
    chats: { handover: () => s.notifications.store.chatsHandover() },
    needsYou: s.needsYou,
    pins: s.pins,
    inbox: s.inbox,
  };
  /** The terminals open here, as the hand-over is told. */
  const terminals: { id: string; spaceId: string }[] = [];
  /** The spaces a machine move is at, as the hand-over is told. */
  const moving = new Set<string>();
  /** As main.ts makes the side that hands spaces over; again is a restart of it. */
  const givingSide = (now?: () => number) => {
    const giving = new Giving({
      dataDir,
      links,
      stores: handoverStores,
      agents: s.agents,
      terminals: async () => terminals,
      closeTerminal: async (id) => {
        terminals.splice(0, terminals.length, ...terminals.filter((t) => t.id !== id));
      },
      connected: () => true,
      levelOf: (host) => s.levels.ofMachine(host),
      moving: (id) => moving.has(id),
      ...(now && { now }),
    });
    giving.start();
    return giving;
  };
  let giving = givingSide();
  const served = new Served({
    handover: (link, ask) => giving.answer(link, ask),
    tracker: s.tracker,
    workers,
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
    workers,
    links,
    machines,
    peers: (id) => (channels.get(id)?.() ? channelTo(channels.get(id) as () => App) : undefined),
    spaces: s.spaces,
    spaceAgents: s.spaceAgents,
    inbox: s.inbox,
    descriptions: s.descriptions,
    everyMs: 100_000,
    tracker: s.tracker,
    news: linkedAlerts(s.notifications),
  });
  linking = new Linking({
    links,
    others,
    served,
    inbox: s.inbox,
    levels: s.levels,
    answered: (id) => s.chain.answeredOverLink(id),
    workers: { linked: workers, tracker: s.tracker, spaces: s.spaces, setting: () => s.agentsAcross.get() },
  });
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
  const client = { attachments: tmp(), siteStorage: tmp() };
  /** The side that takes spaces over; a new one is a restart of it. */
  const takingSide = () =>
    new HandoverTaker({
      dataDir,
      links,
      stores: handoverStores,
      fetch: (link) => {
        const app = channels.get(link)?.();
        return app && (async (path, init) => app.request(path, init));
      },
      resolveFolder: (path) => s.agents.resolveFolder(path, meatspaceHost()),
      projectsDir: s.dirs.projects,
      loosestMode: () => "auto",
      hasRole: () => true,
      sendMode: () => s.notifications.store.sendMode,
      client,
    });
  const me = {
    client,
    moving,
    terminals,
    takingSide,
    handoverStores,
    get giving() {
      return giving;
    },
    restartGiving(now?: () => number) {
      giving.stop();
      giving = givingSide(now);
    },
    workers,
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
