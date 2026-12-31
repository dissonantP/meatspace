import { plainReply, type TrackerCard, type TrackerStart } from "@meatspace/shared";
import { clock, day } from "../ui/time";

/** How long since `since`, in words, e.g. 12 minutes; nothing under a minute. */
export function lasting(since: string, now = Date.now()): string | undefined {
  const min = Math.floor((now - Date.parse(since)) / 60_000);
  if (min < 1) return undefined;
  const [n, unit] = min < 60 ? [min, "minute"] : min < 48 * 60 ? [min / 60, "hour"] : [min / 1440, "day"];
  const whole = Math.floor(n);
  return `${whole} ${unit}${whole === 1 ? "" : "s"}`;
}

/** A time with its day, unless that's today: 7:20 PM; yesterday, 7:20 PM; Dec 25, 7:20 PM. */
function dayTime(iso: string, now: number): string {
  const d = new Date(iso);
  const time = clock(d);
  const near = new Map([
    [0, ""],
    [-1, "yesterday, "],
    [1, "tomorrow, "],
  ]);
  for (const [days, name] of near) {
    const other = new Date(now);
    other.setDate(other.getDate() + days);
    if (other.toDateString() === d.toDateString()) return name + time;
  }
  return `${day(iso)}, ${time}`;
}

/** An agent's text without its styling, Markdown marks and links' addresses; its lines stay. */
const unmarked = (text: string) =>
  plainReply(text)
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|`+|^[ \t]*(?:#+|>|[-*])(?:[ \t]+|$)/gm, "")
    .trim();

/** The same as one line. */
const plain = (text: string) => unmarked(text).replace(/\s+/g, " ").trim();

/** How long an ask can be on a card's line. */
const SHORT = 200;

/** An ask as a card's line has it. The question comes at a reply's end, so of a long one that's what stays. */
function short(text: string): string {
  if (text.length <= SHORT) return text;
  const end = text.slice(-SHORT);
  // The first is cut off, most likely.
  const [, ...sentences] = end.split(/(?<=[.!?])\s+/);
  return sentences.findLast((sentence) => sentence.endsWith("?")) ?? `…${end.replace(/^\S*\s/, "")}`;
}

type Ask = NonNullable<TrackerCard["ask"]>;

/** What the user has to do for a card that waits for them. */
function askOf({ kind, text: said }: Ask, whole: boolean): string {
  // What a permission is for can be a command, which has to be shown as it is.
  const text =
    said &&
    (kind === "permission"
      ? whole
        ? said.trim()
        : said.replace(/\s+/g, " ").trim()
      : whole
        ? unmarked(said)
        : short(plain(said)));
  switch (kind) {
    case "asked":
      return text || "Needs you, but didn't say what for";
    case "marked":
      return text ? `You marked it: ${text}` : "You marked it";
    case "permission":
      return text ? `Needs permission: ${text}` : "Needs permission";
    case "question":
      return text || "Has a question for you";
    case "login":
      return "Needs you to log in";
    case "crash":
      return "The agent crashed";
    case "left":
      return text ? `Left unfinished: ${text}` : "Its agent left it unfinished";
    case "stopped":
      return "Stopped: tell its agent to go on";
    case "lapsed":
      return text || "Not started";
    case "not_started":
      return "Not started: tell its agent to begin";
  }
}

/** The subtask, however far down, that waits for the user with what the card says it waits for. */
function askerOf(card: TrackerCard, ask: Ask): TrackerCard | undefined {
  const under = card.subtasks?.find(
    (c) => c.ask?.kind === ask.kind && c.ask.text === ask.text && c.since === card.since,
  );
  return under && (askerOf(under, ask) ?? under);
}

/** How many of a card's subtasks are done, and how much waits for the user if that's more than its line says. */
export function subtasksOf(card: TrackerCard, subtasks: TrackerCard[]): string {
  const blocked = blockedIn(card);
  const on = blocked ? `, ${blocked} blocked on you` : "";
  return `${doneIn(subtasks)} of ${subtasks.length} subtask${subtasks.length === 1 ? "" : "s"} done${on}`;
}

/** The same as short as a card's line takes it: `2/4`. */
export function countOf(card: TrackerCard, subtasks: TrackerCard[]): string {
  const blocked = blockedIn(card);
  return `${doneIn(subtasks)}/${subtasks.length}${blocked ? `, ${blocked} blocked` : ""}`;
}

const doneIn = (cards: TrackerCard[]) => cards.filter((c) => c.status === "done").length;
/** How many it waits on the user for, when that's more than the one it says. */
const blockedIn = ({ status, asks = [] }: TrackerCard) => (status === "blocked" && asks.length > 1 ? asks.length : 0);

function startOf({ on, at, task }: TrackerStart, now: number): string {
  if (on === "agent_free") return "Starts when the agent is free";
  if (on === "limit_reset")
    return at ? `Starts when your limit resets, ${dayTime(at, now)}` : "Starts when your limit resets";
  if (on === "task_done")
    return task ? `Starts when "${short(plain(task))}" is done` : "Starts when another task is done";
  if (on === "machine_back") return "Starts when its machine is back";
  if (on === "asks_answered") return "Starts when you've unblocked its agent";
  if (on === "in_turn") return "Starts when its turn comes";
  if (!at) return "Starts by itself";
  const time = dayTime(at, now);
  return time === clock(new Date(at)) ? `Starts at ${time}` : `Starts ${time}`;
}

/** What a card is called: one of no request has only its line to go by. */
export const nameOf = (card: TrackerCard) => card.title ?? lineOf(card);

/** The user's feedback on a card, as the message its space's agent gets. */
export const feedbackOn = (card: TrackerCard, text: string) =>
  `About "${nameOf(card)}" on the tracker${card.id ? ` (card ${card.id})` : ""}:\n\n${text}`;

/** The line under a card's title: how it stands. With `whole`, what's asked isn't cut, and keeps its lines. */
export function lineOf(card: TrackerCard, now = Date.now(), whole = false): string {
  if (card.ask) {
    const asker = askerOf(card, card.ask);
    const asks = askOf(card.ask, whole);
    return asker?.title ? `${asker.title}: ${asks}` : asks;
  }
  if (card.starts) return startOf(card.starts, now);
  if (card.doneAt) {
    return `${card.end ? "Space deleted" : "Done"} ${dayTime(card.doneAt, now)}`;
  }
  // A part handed over a link says only how it stands there.
  if (card.status === "queued") return "Waiting to start";
  if (card.status === "sleeping") return "Sleeping";
  if (card.status === "blocked") return "Waiting for you";
  const long = card.since && lasting(card.since, now);
  return long ? `Running for ${long}` : "Running";
}
