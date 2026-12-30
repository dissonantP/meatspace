import { type Need, type NeedAction, SHARED_TYPES, type SharedItem } from "@meatspace/shared";
import type { Facts, MachineFacts, Needs } from "./facts";
import { itemsAt, kind, listed, named, plural, typeNames, versionOf } from "./words";

/** The items the machine is to have, by the boxes ticked. */
const ticked = (items: SharedItem[], name: string) => items.filter((i) => !i.off.includes(name));
const runsCode = (item: SharedItem) => SHARED_TYPES.some((t) => t.id === item.type && t.runsCode);
/** Known well enough to say what it lacks: it's there, or was let go to sleep. */
const known = ({ info }: MachineFacts) => info.connected || !!info.asleep;

/** What a machine's client is too old to do, of what's asked of it; each a sentence. */
function lacking({ info, release, ownAccount, sent }: MachineFacts, facts: Facts): string[] {
  const { name } = info;
  const theirs = ticked(facts.items, name);
  const lacks: string[] = [];
  if (info.sharedInstructions === undefined && theirs.length)
    lacks.push(`Your ${typeNames(theirs.map((i) => i.type))} can't be copied to ${name} until the client is updated.`);
  else {
    const newer = theirs.filter((i) => {
      const since = SHARED_TYPES.find((t) => t.id === i.type && "since" in t);
      return since && "since" in since && release !== undefined && release < since.since;
    });
    if (newer.length)
      lacks.push(`Your ${typeNames(newer.map((i) => i.type))} can't be copied to ${name} until the client is updated.`);
  }
  if (!info.showsOwn && info.shared?.kept?.some((k) => sent.has(k.path)))
    lacks.push(`How ${name}'s own files differ from yours can't be shown until then.`);
  if (info.claudeAccounts === undefined && !ownAccount && !info.meatspace && !info.platform?.startsWith("darwin"))
    lacks.push(`Claude on ${name} can't be put on Meatspace's account until then.`);
  if (info.writes === undefined && facts.background?.host === name)
    lacks.push(`Summaries and briefings, which ${name} is picked to write, can't be written until then.`);
  return lacks;
}

/** Said by the button: what an update does besides. */
function updateNotes({ info }: MachineFacts): string {
  const { working } = info;
  if (working) return `Updating stops its ${plural(working, "working agent")}; they go on when next used.`;
  return "Its agents stop for the update, and go on when next used.";
}

/** The client has to be installed, forgotten or updated for something to work. */
function client(machine: MachineFacts, facts: Facts): Need | undefined {
  const { info, updatable } = machine;
  const { name, needs, update, lastSeen } = info;
  const about = { machine: name, actions: [] as NeedAction[] };
  const hosts: NeedAction = { do: "open", section: "hosts", label: "Open machines" };
  if (needs === "forget")
    return {
      ...about,
      id: `client:${name}`,
      version: "forget",
      short: "client is another Meatspace's",
      title: `The Meatspace client on ${name} belongs to another Meatspace`,
      detail: `Spaces on ${name} can't run until it's told to forget that one.`,
      actions: [hosts],
    };
  // One never seen is still being set up.
  if (needs === "install" && lastSeen)
    return {
      ...about,
      id: `client:${name}`,
      version: "install",
      short: "client missing",
      title: `The Meatspace client is gone from ${name}`,
      detail: `Spaces on ${name} can't run until it's installed again.`,
      actions: [hosts],
    };
  const lacks = needs === "update" ? [`Spaces on ${name} are offline until the client is updated.`] : [];
  if (needs !== "update" && info.connected && info.updateAvailable) lacks.push(...lacking(machine, facts));
  const running = update?.state === "running";
  const failed = update?.state === "failed";
  if (!lacks.length && !running && !failed) return undefined;
  // A failed update is news, also where what's lacking hasn't changed.
  const id = { ...about, id: `client:${name}`, version: versionOf(lacks, failed && update.said) };
  if (running)
    return {
      ...id,
      short: "updating",
      title: `The Meatspace client on ${name} is being updated`,
      detail: "This takes a few minutes.",
    };
  const account = info.claudeAccounts === undefined && !info.meatspace;
  const again: NeedAction[] = updatable ? [{ do: "update", again: failed, account }] : [];
  return {
    ...id,
    short: failed ? "update failed" : "client out of date",
    title: failed
      ? `Updating the Meatspace client on ${name} failed`
      : `The Meatspace client on ${name} is out of date`,
    detail: [...lacks, failed ? update.said : updateNotes(machine)].filter(Boolean).join(" "),
    actions: failed ? [...again, hosts] : again.length ? again : [hosts],
  };
}

/** "SKILL.md differs": which files, the first two by name, within their item's folder where there's one item. */
function differing(paths: string[], items: number): string {
  const short = (path: string) => (items === 1 ? path.replace(/^skills\/[^/]+\/|^[^/]+\//, "") : path);
  const names = paths.toSorted().map(short);
  const said = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more files`] : names;
  return `${listed(said)} ${names.length === 1 ? "differs" : "differ"}`;
}

/** The machine's own versions of shared files, in one line. */
function ownFiles({ info, sent }: MachineFacts): Need | undefined {
  const { name, connected, sharedInstructions } = info;
  if (!connected || !sharedInstructions) return undefined;
  const kept = (info.shared?.kept ?? []).filter((k) => sent.has(k.path));
  if (!kept.length) return undefined;
  const paths = kept.map((k) => k.path);
  const take = kept.filter((k) => k.take).map((k) => k.path);
  const all = take.length < kept.length ? paths : [];
  const items = itemsAt(paths, sent);
  const shows = !!info.showsOwn;
  return {
    id: `own-files:${name}`,
    version: versionOf(paths.toSorted()),
    machine: name,
    short: `${plural(kept.length, "file")} of its own`,
    title:
      items.length === 1 && items[0]
        ? `${name} has its own version of ${named(items[0])}`
        : `${name} has its own versions of ${items.length} things you share`,
    detail: [
      `${differing(paths, items.length)} from your shared ${items.length === 1 ? "one" : "ones"}.`,
      ...(shows ? [] : [`Update the client on ${name} to see how.`]),
      `If you use the shared ${items.length === 1 ? "version" : "versions"}, a backup stays on ${name}.`,
    ].join(" "),
    actions: [
      { do: "use-shared", take, all, shows },
      { do: "dismiss", label: "Keep its own" },
    ],
  };
}

/** Sharing that's off there, with something to share. */
function sharingOff(machine: MachineFacts, facts: Facts): Need | undefined {
  // An account that runs a Meatspace has instructions of its own, which aren't offered to be written over.
  if (!known(machine) || machine.info.meatspace) return undefined;
  const { name, sharedInstructions, sharedCode } = machine.info;
  const theirs = ticked(facts.items, name);
  const text = theirs.filter((i) => !runsCode(i));
  const code = theirs.filter(runsCode);
  const off = (what: "text" | "code", items: SharedItem[], risk: string): Need => ({
    id: `${what}-off:${name}`,
    version: "off",
    machine: name,
    short: what === "text" ? "sharing is off" : "hooks and workflows off",
    title: `Your ${typeNames(items.map((i) => i.type))} aren't copied to ${name}`,
    detail: `Sharing them is off there. ${risk}`,
    actions: [
      { do: "turn-on", what },
      { do: "dismiss", label: "Leave it off" },
    ],
  });
  if (sharedInstructions === false && text.length)
    return off("text", text, `Once it's on, Meatspace can run anything on ${name}, through the Claude sessions there.`);
  if (sharedInstructions && sharedCode === false && code.length)
    return off("code", code, `Turning it on lets Meatspace run anything on ${name}.`);
  return undefined;
}

/** A send that failed, and hooks that are there but can't run. */
function trouble({ info }: MachineFacts, facts: Facts): Need[] {
  const { name, connected, shared, sharedCode } = info;
  if (!connected) return [];
  const needs: Need[] = [];
  if (shared?.error)
    needs.push({
      id: `send:${name}`,
      version: "failed",
      machine: name,
      short: "couldn't send",
      title: `Your shared files couldn't be copied to ${name}`,
      detail: `${name} has what it had before. ${shared.error}`,
      actions: [{ do: "open", section: "sharing", label: "Open Sharing" }],
    });
  if (!sharedCode) return needs;
  const hooks = new Set(ticked(facts.items, name).flatMap((i) => (i.type === "hooks" ? [i.name] : [])));
  for (const hook of shared?.hooks ?? [])
    if (hook.broken && hooks.has(hook.name))
      needs.push({
        id: `hook:${name}:${hook.name}`,
        version: versionOf(hook.broken),
        machine: name,
        short: `hook ${hook.name} can't run`,
        title: `The ${kind("hooks")} “${hook.name}” can't run on ${name}`,
        detail: `What it should block goes through there. ${hook.broken}`,
        actions: [{ do: "open", section: "sharing", label: "Open Sharing" }],
      });
  return needs;
}

/** A wake or sleep command that failed. */
function commands({ info }: MachineFacts): Need[] {
  const { name, commandFailed = {} } = info;
  return (["wake", "sleep"] as const).flatMap((which) => {
    const said = commandFailed[which];
    if (!said) return [];
    return [
      {
        id: `${which}:${name}`,
        version: versionOf(said),
        machine: name,
        short: `${which} command failed`,
        title: `The ${which} command for ${name} failed`,
        detail: `${which === "wake" ? `${name} may not wake when a space there needs it.` : `${name} may stay awake.`} ${said}`,
        actions: [{ do: "open", section: "hosts", label: "Open machines" }],
      },
    ];
  });
}

export const machineNeeds: Needs = (facts) =>
  facts.machines.flatMap((machine) =>
    [
      client(machine, facts),
      ownFiles(machine),
      sharingOff(machine, facts),
      ...trouble(machine, facts),
      ...commands(machine),
    ].filter((need) => !!need),
  );
