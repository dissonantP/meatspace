import { CronSchedule, type HearAboutSubspaces } from "@meatspace/shared";

/** "Hear about subspaces", as its select names the modes. */
export const HEAR_MODES: Record<HearAboutSubspaces["mode"], string> = {
  "with-next-message": "With next message",
  schedule: "On a schedule",
  "after-turns": "Once enough has changed",
  never: "Never",
};

export const HEAR_INFO =
  "Sets when a space's agent hears what changed in its subspaces. “With next message” waits for you: it adds what's new since the last briefing to your next message (each space keeps a bookmark), or nothing if nothing changed. “On a schedule” and “Once enough has changed” put a briefing in the agent's queue and wake it: on the schedule, or after the set number of turns end (or crash) in its subspaces. Nothing is sent twice.";

/** "Hear about subspaces" as it's edited: the schedule and turn count as typed, kept while another mode is picked. */
export type HearDraft = { hear: HearAboutSubspaces["mode"]; schedule: string; turns: string };

export const toHearDraft = (h: HearAboutSubspaces = { mode: "with-next-message" }): HearDraft => ({
  hear: h.mode,
  schedule: h.mode === "schedule" ? h.schedule : "",
  turns: h.mode === "after-turns" ? String(h.turns) : "",
});

/** "Hear about subspaces" as the draft says, if it's valid. */
export function hearingOf(d: HearDraft): HearAboutSubspaces | undefined {
  if (d.hear === "schedule") {
    const schedule = CronSchedule.safeParse(d.schedule);
    return schedule.success ? { mode: d.hear, schedule: schedule.data } : undefined;
  }
  if (d.hear === "after-turns") {
    const turns = Number(d.turns);
    return Number.isInteger(turns) && turns > 0 ? { mode: d.hear, turns } : undefined;
  }
  return { mode: d.hear };
}
