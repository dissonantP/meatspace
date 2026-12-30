import { useId } from "react";
import { Field, FieldError, SelectControl } from "../ui/Field";
import { InfoCard } from "../ui/InfoCard";
import { HEAR_INFO, HEAR_MODES, type HearDraft, hearingOf } from "./hearing";
import "./hear-field.css";

/** Daily at 09:00, and 10 turns: what a mode's field starts with when it's picked and still empty. */
const FIRST_SCHEDULE = "0 9 * * *";
const FIRST_TURNS = "10";

/** The draft with `hear` picked, its field filled in if it's empty, so it's valid at once. */
const withMode = (d: HearDraft, hear: HearDraft["hear"]): HearDraft => ({
  ...d,
  hear,
  schedule: hear === "schedule" && !d.schedule ? FIRST_SCHEDULE : d.schedule,
  turns: hear === "after-turns" && !d.turns ? FIRST_TURNS : d.turns,
});

const OPTIONS = Object.entries(HEAR_MODES).map(([value, label]) => ({ value, label }));

/** "Hear about subspaces", with the schedule or "after [N] turns" inline for the modes that have one. */
export function HearField({ draft, onChange }: { draft: HearDraft; onChange: (d: HearDraft) => void }) {
  const id = useId();
  // Marked once something's typed that isn't valid.
  const wrong = (typed: string) => typed !== "" && !hearingOf(draft);
  const badSchedule = draft.hear === "schedule" && wrong(draft.schedule);
  const badTurns = draft.hear === "after-turns" && wrong(draft.turns);
  const error =
    (badSchedule && "Enter a cron schedule, like 0 9 * * *.") ||
    (badTurns && "Enter a whole number above 0.") ||
    undefined;
  return (
    <Field label="Hear about subspaces" id={id} aside={<InfoCard label="Hear about subspaces">{HEAR_INFO}</InfoCard>}>
      <div className="ms-hear">
        <SelectControl
          id={id}
          options={OPTIONS}
          value={draft.hear}
          onChange={(v) => onChange(withMode(draft, v as HearDraft["hear"]))}
        />
        {draft.hear === "schedule" && (
          <input
            className="ms-mono"
            aria-label="Schedule"
            value={draft.schedule}
            onChange={(e) => onChange({ ...draft, schedule: e.currentTarget.value })}
            aria-invalid={badSchedule || undefined}
            aria-describedby={badSchedule ? `${id}-error` : undefined}
          />
        )}
        {draft.hear === "after-turns" && (
          <>
            <span className="ms-hear-word">after</span>
            <input
              className="ms-hear-turns"
              type="number"
              min={1}
              step={1}
              aria-label="Turns"
              value={draft.turns}
              onChange={(e) => onChange({ ...draft, turns: e.currentTarget.value })}
              aria-invalid={badTurns || undefined}
              aria-describedby={badTurns ? `${id}-error` : undefined}
            />
            <span className="ms-hear-word">turns</span>
          </>
        )}
      </div>
      {error && <FieldError id={id} error={error} />}
    </Field>
  );
}
