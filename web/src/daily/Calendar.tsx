import type { DailyGoals, Day } from "@meatspace/shared";
import { useState } from "react";
import { IconButton } from "../ui/Icon";
import { dayName, monthDays, monthName, monthStart, todosOn } from "./days";

const WEEK = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

type CalendarProps = { goals: DailyGoals; selected: Day; onPick: (day: Day) => void };

/** A month, of the day showing until it's turned: days with an entry or a todo are filled, and past ones without can't be picked. */
export function Calendar({ goals: { today, todos, days }, selected, onPick }: CalendarProps) {
  const [turned, setTurned] = useState<{ from: Day; month: Day }>();
  const month = turned?.from === selected ? turned.month : monthStart(selected);
  const turn = (n: number) => setTurned({ from: selected, month: monthStart(month, n) });
  const filled = (day: Day) => days.includes(day) || todosOn(todos, day, today).length > 0;
  const grid = monthDays(month);
  const earliest = [today, ...days, ...todos.flatMap((t) => t.done ?? [])].sort()[0] ?? today;

  return (
    <aside className="ms-daily-cal" aria-label="Calendar">
      <header>
        <h2>{monthName(month)}</h2>
        <IconButton
          name="back"
          label="Earlier month"
          className="ghost"
          disabled={month <= earliest}
          onClick={() => turn(-1)}
        />
        <IconButton name="forward" label="Later month" className="ghost" onClick={() => turn(1)} />
      </header>
      <div className="ms-daily-grid">
        {WEEK.map((name) => (
          <abbr key={name} title={name}>
            {name[0]}
          </abbr>
        ))}
        {grid.days.map((day, i) => (
          <button
            key={day}
            type="button"
            style={i === 0 ? { gridColumnStart: grid.before + 1 } : undefined}
            aria-label={dayName(day)}
            aria-pressed={day === selected}
            aria-current={day === today ? "date" : undefined}
            data-filled={filled(day) || undefined}
            disabled={day < today && !filled(day)}
            onClick={() => onPick(day)}
          >
            {i + 1}
          </button>
        ))}
      </div>
      <p>Past days show what you did. Pick a later day to plan a todo for it.</p>
    </aside>
  );
}
