import type { SharedItem, TakenItem } from "@meatspace/shared";
import { when } from "../ui/time";
import { type Machine, onMachine } from "./sharing";

/**
 * Whether the machine has the item now, as far as what it last said goes: a tick alone says what it's to get, not what
 * it has. One changed and waiting for the user's OK is there as it was before.
 */
export function hasItem(item: SharedItem, machine: Machine): boolean {
  if (!machine.state?.at || (machine.connected && machine.sharedInstructions === undefined)) return false;
  if (item.off.includes(machine.name) || item.waiting === "new") return false;
  const state = onMachine(item, machine);
  if (state?.word === "broken") return !!state.there;
  return !["copying is off", "held back", "keeps its own"].includes(state?.word ?? "");
}

export const forYourOk = (n: number) => `${n} ${n === 1 ? "waits" : "wait"} for your OK`;

/** "Everything", "Everything except 2" or "Nothing", of what there is to copy. */
export const amount = (has: number, of: number) =>
  has === 0 ? "Nothing" : has === of ? "Everything" : `Everything except ${of - has}`;

/** How many of these the machine has, and why some that are ticked for it aren't simply there. */
export function tally(items: readonly SharedItem[], machine: Machine) {
  const ticked = items.filter((i) => !i.off.includes(machine.name));
  const states = ticked.map((i) => onMachine(i, machine));
  const count = (word: string) => states.filter((s) => s?.word === word).length;
  // A broken one that's there counts as had, so it isn't one of what's missing.
  const there = states.filter((s) => s?.word === "broken" && s.there).length;
  const waiting = ticked.filter((i) => i.waiting).length;
  const others = (
    [
      [count("held back"), "held back", "held back"],
      [count("keeps its own"), "keeps its own version", "keep their own version"],
      [there, "is copied but can't run there", "are copied but can't run there"],
      [count("broken") - there, "can't run there", "can't run there"],
    ] as const
  ).flatMap(([n, one, many]) => (n ? [`${n} ${n === 1 ? one : many}`] : []));
  const notes = [...(waiting ? [forYourOk(waiting)] : []), ...others];
  return { has: items.filter((i) => hasItem(i, machine)).length, of: items.length, notes };
}

/** What a machine has of these, or with none got or being sent, how many are picked for it. */
export function copiedCount(items: readonly SharedItem[], machine: Machine): string {
  const picked = items.filter((i) => !i.off.includes(machine.name));
  const { has, of } = tally(items, machine);
  const sent = machine.state?.at;
  const off =
    machine.sharedInstructions === false || picked.every((i) => onMachine(i, machine)?.word === "copying is off");
  if (has || !picked.length || (sent && !off)) return `${has} of ${of} copied`;
  return `${picked.length} picked, ${sent ? "none being sent" : "none copied yet"}`;
}

/**
 * What's copied here from a link, of what it offers that isn't taken from another one. A new one that waits, or one
 * with a problem, isn't here.
 */
export function takenTally(items: readonly TakenItem[]) {
  const own = items.filter((i) => !i.from);
  const here = own.filter((i) => i.state !== "offered" && i.waiting !== "new" && !i.problem);
  return { has: here.length, of: own.length, waiting: items.filter((i) => i.state === "waiting").length };
}

/**
 * The line that says it all. Turned off there, it keeps what it got before (only its own command removes that), so
 * that's not "Nothing".
 */
export function headline(items: readonly SharedItem[], machine: Machine): string {
  if (machine.state?.error) return "Not up to date";
  if (machine.sharedInstructions === false && machine.state?.at) return "Nothing is sent now";
  const { has, of } = tally(items, machine);
  return amount(has, of);
}

export const sendFailure = ({ state }: Machine) => (state?.error ? `Couldn't send: ${state.error}` : undefined);

/** What about the machine itself keeps the count from being the whole story. */
export function standing(machine: Machine): string[] {
  const failure = sendFailure(machine);
  return failure ? [failure, ...about(machine)] : about(machine);
}

function about({ connected, sharedInstructions, sharedCode, state }: Machine): string[] {
  const off = [
    sharedInstructions === false && `Copying is off there${state?.at ? ": what it got before stays" : ""}`,
    sharedInstructions && sharedCode === false && "Hooks and workflows are off there",
  ].flatMap((s) => (s ? [s] : []));
  if (!connected)
    return [
      state?.at ? `Away, last sent ${when(state.at)}: later changes go when it's back` : "Away, nothing sent yet",
      ...off,
    ];
  if (sharedInstructions === undefined) return ["Its client needs an update"];
  if (sharedInstructions && !state?.at && !state?.error) return ["Nothing sent yet", ...off];
  return off;
}
