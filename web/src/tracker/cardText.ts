import type { TrackerCard } from "@meatspace/shared";
import { clock, day } from "../ui/time";

/** How long since `since`, in words, e.g. 12 minutes; nothing under a minute. */
export function lasting(since: string, now = Date.now()): string | undefined {
  const min = Math.floor((now - Date.parse(since)) / 60_000);
  if (min < 1) return undefined;
  const [n, unit] = min < 60 ? [min, "minute"] : min < 48 * 60 ? [min / 60, "hour"] : [min / 1440, "day"];
  const whole = Math.floor(n);
  return `${whole} ${unit}${whole === 1 ? "" : "s"}`;
}

/** A time with its day, unless that's today: 7:20 PM; Yesterday, 7:20 PM; Dec 25, 7:20 PM. */
function dayTime(iso: string, now: number): string {
  const d = new Date(iso);
  const time = clock(d);
  const near = new Map([
    [0, ""],
    [-1, "Yesterday, "],
    [1, "tomorrow, "],
  ]);
  for (const [days, name] of near) {
    const other = new Date(now);
    other.setDate(other.getDate() + days);
    if (other.toDateString() === d.toDateString()) return name + time;
  }
  return `${day(iso)}, ${time}`;
}

/** What the user has to do for a blocked card. */
function askOf({ kind, text }: NonNullable<TrackerCard["ask"]>): string {
  switch (kind) {
    case "asked":
      return text ?? "Waiting for your answer";
    case "permission":
      return text ? `Needs permission: ${text}` : "Needs permission";
    case "question":
      return text ?? "Has a question for you";
    case "login":
      return "Needs you to log in";
    case "crash":
      return "The agent crashed";
  }
}

function startOf({ on, at }: NonNullable<TrackerCard["starts"]>, now: number): string {
  if (on === "agent_free") return "Starts when the agent is free";
  if (on === "limit_reset")
    return at ? `Starts when your limit resets, ${dayTime(at, now)}` : "Starts when your limit resets";
  if (!at) return "Starts by itself";
  const time = dayTime(at, now);
  return time === clock(new Date(at)) ? `Starts at ${time}` : `Starts ${time}`;
}

/** What a card is called: one of no request has only its line to go by. */
export const nameOf = (card: TrackerCard) => card.title ?? lineOf(card);

/** The user's feedback on a card, as the message its space's agent gets. */
export const feedbackOn = (card: TrackerCard, text: string) =>
  `About "${nameOf(card)}" on the tracker${card.id ? ` (card ${card.id})` : ""}:\n\n${text}`;

/** The line under a card's title: how it stands. */
export function lineOf(card: TrackerCard, now = Date.now()): string {
  if (card.ask) return askOf(card.ask);
  if (card.starts) return startOf(card.starts, now);
  if (card.doneAt) {
    const time = dayTime(card.doneAt, now);
    return card.end ? `Space deleted, ${time.replace(/^Y/, "y")}` : time;
  }
  const how = card.running ? "Running" : "Nothing running";
  const long = card.since && lasting(card.since, now);
  return long ? `${how} for ${long}` : how;
}
