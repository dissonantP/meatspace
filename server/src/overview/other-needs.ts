import { AGENT_CLIS, type AgentCliId, isReady, type Need, type NeedAction } from "@meatspace/shared";
import type { Facts, Needs } from "./facts";
import { kind, listed, plural, versionOf } from "./words";

/** How long before a sign-in ends it's said, as the accounts in Accounts & defaults do. */
const SOON_MS = 7 * 24 * 3600_000;

const cliName = (id: string) => AGENT_CLIS[id as AgentCliId] ?? id;
const open = (section: string, label: string, item?: string): NeedAction => ({
  do: "open",
  section,
  label,
  ...(item && { item }),
});

/** What waits for the user's review. */
const reviews: Needs = ({ items, machines }) =>
  items.flatMap((item) => {
    const { waiting, type, name } = item;
    if (!waiting || !machines.length) return [];
    const what = kind(type);
    const code = type === "hooks" || type === "workflows";
    return [
      {
        kind: "review",
        id: `review:${type}:${name}`,
        version: item.hash || waiting,
        short: `${what} ${name} to review`,
        title: `${waiting === "new" ? "New" : waiting === "changed" ? "Changed" : "Removed"} ${what} to review: ${name}`,
        detail:
          waiting === "removed"
            ? "Your other machines keep it until you approve that."
            : `${code ? "It runs" : "It's used"} on your other machines once you approve it.`,
        actions: [{ do: "review", item, machines: machines.map((m) => m.info.name) }],
      },
    ];
  });

/** A Meatspace that asks to link with this one, which only the user approves. */
const linkRequests: Needs = ({ linkRequests = [] }) =>
  linkRequests.map(({ id, name, code }) => ({
    kind: "review",
    id: `link:${id}`,
    version: code,
    short: `${name} wants to link`,
    title: `${name} wants to link with this Meatspace`,
    detail: `Check that it shows the code ${code} before you approve.`,
    actions: [open("links", "Review", id)],
  }));

/** What's taken from a linked Meatspace and waits. */
const taken: Needs = ({ taken = [] }) =>
  taken.map(({ id, type, name, waiting, hash, link, replaces }) => {
    const what = kind(type);
    const how = waiting === "new" ? "New" : waiting === "changed" ? "Changed" : "Removed";
    return {
      kind: "review",
      id: `take:${id}`,
      version: hash,
      short: `${what} ${name} to review`,
      title: `${how} ${what} to review: ${name}`,
      detail: replaces
        ? `From ${link}. Approving replaces your own one here.`
        : `From ${link}. Nothing here changes until you approve.`,
      actions: [{ do: "review-taken", id, type, name, waiting, link, ...(replaces && { replaces }) }],
    };
  });

const logins: Needs = ({ here, clis, usedClis, waiting, account, now }) => {
  const needs: Need[] = [];
  const noneReady = !!clis && !clis.some(isReady);
  const out = (clis ?? []).filter((c) => c.status === "not-logged-in" && usedClis.has(c.id));
  for (const { id } of out)
    needs.push({
      kind: "broken",
      id: `login:${id}:${here}`,
      version: "out",
      short: `${cliName(id)} logged out`,
      title: `${cliName(id)} on ${here} is logged out`,
      detail: `Spaces that run it can't answer until you log in${noneReady ? ", and no summaries or briefings are written" : ""}.`,
      actions: [{ do: "login", cli: id }],
    });
  for (const { host, cli } of waiting)
    if (host !== here || !out.some((c) => c.id === cli))
      needs.push({
        kind: "broken",
        id: `login:${cli}:${host}`,
        version: "waiting",
        ...(host !== here && { machine: host }),
        short: `${cliName(cli)} logged out`,
        title: `${cliName(cli)} on ${host} is logged out`,
        detail: "Messages to its spaces wait until you log in there.",
        actions: [host === here ? { do: "login", cli } : open("agent-clis", "Open accounts")],
      });
  const ends = account?.signInEnds;
  const left = ends ? Date.parse(ends) - now : undefined;
  if (ends && left !== undefined && left < SOON_MS && !out.some((c) => c.id === "claude"))
    needs.push({
      kind: "setup",
      id: "login-ending:claude",
      version: ends,
      short: "login ending",
      title: `The Claude login for ${account.email} ${left <= 0 ? "has ended" : `ends on ${ends.slice(0, 10)}`}`,
      detail: "Agents can't answer on it after that until you log in again.",
      actions: [{ do: "login", cli: "claude" }],
    });
  return needs;
};

/** Alerts that are on and reach nobody. */
const notifications: Needs = ({ notifications: n }) => {
  if (!n) return [];
  const sends = Object.values(n.events).some(Boolean) || (n.sendMode !== "none" && n.senders.length > 0);
  const nobody = n.notifier === "device" ? !n.pushDevices : !(n.pushover.userKey && n.pushover.appToken);
  if (!sends || !nobody) return [];
  return [
    {
      kind: "setup",
      id: "notifications",
      version: n.notifier,
      short: "alerts reach nobody",
      title: "Your notifications reach nobody",
      detail:
        n.notifier === "device"
          ? "No phone or browser has push on, so you aren't told when a space is blocked or has crashed."
          : "Pushover's keys aren't set, so you aren't told when a space is blocked or has crashed.",
      actions: [open("notifications", "Set up"), { do: "dismiss", label: "Leave it off" }],
    },
  ];
};

const background: Needs = ({ background: b }) =>
  b?.problem
    ? [
        {
          kind: "broken",
          id: "background",
          version: versionOf(b.host, b.problem),
          short: "background work stopped",
          title: `Summaries and briefings can't be written: ${b.problem}`,
          detail: `${b.host} is picked to write them. Daily goals and the “needs you” mark wait too.`,
          actions: [open("reporting", "Open background work")],
        },
      ]
    : [];

const environments: Needs = ({ environments }) =>
  environments.flatMap((e) =>
    e.state === "failed"
      ? [
          {
            kind: "broken",
            id: `environment:${e.name}`,
            version: versionOf(e.error),
            machine: e.name,
            short: "environment failed",
            title: `The environment ${e.name} failed`,
            detail: e.spaces.length
              ? `${listed(e.spaces.map((s) => s.name))} can't run on it.`
              : "It isn't ready to use.",
            raw: e.error,
            actions: [{ do: "retry", environment: e.name }, open("hosts", "Open environment", e.name)],
          },
        ]
      : [],
  );

/** A file that's meant to be read and can't be: "it can't be read", "its frontmatter can't be read" and the like. */
const UNREADABLE = /can't be read/;

const unreadable: Needs = ({ left, machines, brokenRoles }: Facts) => {
  const roles = brokenRoles.map(
    ({ id, error }): Need => ({
      kind: "broken",
      id: `role:${id}`,
      version: versionOf(error),
      short: `role ${id} can't be read`,
      title: `The role “${id}” can't be read`,
      detail: "No space can start with it until its file is fixed.",
      raw: error,
      actions: [open("roles", "Open role", id)],
    }),
  );
  const known = new Set(brokenRoles.map((r) => `agents/${r.id}.md`));
  // A machine is believed only about what it was sent: the rest of its words would read as Meatspace's.
  const theirs = machines.flatMap(({ info, sent }) =>
    (info.shared?.left ?? []).filter((f) => sent.has(f.path)).map((f) => ({ ...f, machine: info.name })),
  );
  const files = [...left.map((f) => ({ ...f, machine: undefined })), ...theirs].filter(
    (f) => UNREADABLE.test(f.why) && !known.has(f.path),
  );
  return [
    ...roles,
    ...files.map(({ path, why, machine }) => ({
      kind: "broken" as const,
      id: machine ? `unreadable:${machine}:${path}` : `unreadable:${path}`,
      version: versionOf(why),
      ...(machine && { machine }),
      short: `${path} can't be read`,
      title: machine ? `${path} can't be read on ${machine}` : `${path} in your Claude folder can't be read`,
      detail: machine ? `${machine} doesn't get it: ${why}.` : `Your other machines don't get it: ${why}.`,
      actions: [
        machine
          ? open("hosts", "Open machine", machine)
          : open("instructions", "Open Instructions & skills", "not-copied"),
      ],
    })),
  ];
};

/** How old the running version is before a newer one is brought up: new ones can come several times a day. */
const OLD_MS = 7 * 24 * 3600_000;

/** A newer Meatspace, once the running one has some age, and an update that failed. */
const meatspace: Needs = ({ update, now }) => {
  const { kind, running, newer, run } = update ?? {};
  if (!running || (kind !== "button" && kind !== "by-hand")) return [];
  const failed = run?.state === "failed";
  if (run?.state === "running" || (!newer && !failed)) return [];
  const age = now - Date.parse(running.date);
  if (!failed && age < OLD_MS) return [];
  const days = Math.floor(age / (24 * 3600_000));
  return [
    {
      kind: failed ? "broken" : "setup",
      id: "update:meatspace",
      version: failed ? run.startedAt : running.commit,
      short: failed ? "update failed" : "newer version",
      title: failed ? "Updating Meatspace failed" : "A newer Meatspace is available",
      detail: failed ? "The update didn't finish." : `The one running is ${plural(days, "day")} old.`,
      ...(failed && run.error && { raw: run.error }),
      actions: [{ do: "update-host", again: failed, byHand: kind === "by-hand" }],
    },
  ];
};

export const otherNeeds: Needs[] = [
  meatspace,
  reviews,
  taken,
  linkRequests,
  logins,
  notifications,
  background,
  environments,
  unreadable,
];
