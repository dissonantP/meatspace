import { isReady, type Need, type Working } from "@meatspace/shared";
import type { Facts } from "./facts";
import { listed, plural } from "./words";

/** How the machines are: a tick only when each is connected or asleep. Each one that isn't connected is named. */
function machineLine({ machines, plainHosts }: Facts): Working | undefined {
  const all = [
    ...machines.map((m) => ({ ...m.info, client: true })),
    ...plainHosts.map((h) => ({ ...h, client: false })),
  ];
  if (!all.length) return undefined;
  const rest = all.filter((m) => !m.connected && !m.asleep);
  const named = (of: typeof all) => of.map((m) => m.name);
  const asleep = named(all.filter((m) => m.asleep && !m.connected));
  const offline = named(rest.filter((m) => m.client));
  // A plain SSH machine is only reached when something uses it or checks it.
  const stopped = named(rest.filter((m) => !m.client && m.error === "stopped"));
  const failed = named(rest.filter((m) => !m.client && m.error && m.error !== "stopped"));
  const untested = named(rest.filter((m) => !m.client && !m.error));
  const detail = [
    `${all.filter((m) => m.connected).length} of ${all.length} connected`,
    asleep.length && `${listed(asleep)} asleep`,
    offline.length && `${listed(offline)} offline`,
    stopped.length && `${listed(stopped)} stopped`,
    failed.length && `${listed(failed)} failed to connect`,
    untested.length && `${listed(untested)} not tested`,
  ].filter(Boolean);
  return { label: "Machines", detail: detail.join(" · "), ok: !rest.length };
}

/** What was looked at and works; nothing is said of what the list above already has. */
export function working(facts: Facts, needs: Need[]): Working[] {
  const lines: Working[] = [];
  const has = (start: string) => needs.some((n) => n.id === start || n.id.startsWith(`${start}:`));
  const machines = machineLine(facts);
  if (machines) lines.push(machines);
  const ready = (facts.clis ?? []).filter(isReady);
  if (ready.length && !has("login") && !has("login-ending"))
    lines.push({ label: "Agent CLIs", detail: `logged in on ${facts.here}`, ok: true });
  const n = facts.notifications;
  if (n && !has("notifications") && Object.values(n.events).some(Boolean))
    lines.push({
      label: "Notifications",
      detail: n.notifier === "device" ? `on for ${plural(n.pushDevices, "device")}` : "set up for Pushover",
      ok: true,
    });
  const { background } = facts;
  // Another machine's login is only known once something was written there.
  if (background && !background.problem && (background.host === facts.here ? ready.length : true))
    lines.push({ label: "Summaries", detail: `written on ${background.host}`, ok: background.host === facts.here });
  const sharing = facts.machines.filter((m) => m.info.sharedInstructions);
  const inStep = sharing.filter((m) => {
    const { connected, shared } = m.info;
    return connected && !!shared?.at && !shared.error && !shared.kept?.length;
  });
  if (inStep.length && inStep.length === sharing.length)
    lines.push({ label: "Copied files", detail: `up to date on ${plural(inStep.length, "machine")}`, ok: true });
  return lines;
}
