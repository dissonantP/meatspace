import { DailyGoals, type Day } from "@meatspace/shared";
import { useRef } from "react";
import { usePaneZoom } from "../paneZoom";
import { backTo, keepingNav, navigate, type Route } from "../route";
import { lastChat } from "../shell/lastPlace";
import type { Spaces } from "../spaces/spaces";
import { Glyph } from "../ui/Icon";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { usePolled } from "../usePolled";
import { Calendar } from "./Calendar";
import { dayName, todosOn } from "./days";
import { Entry } from "./Entry";
import { Tick, Todos } from "./Todos";
import "./daily.css";

const POLL_MS = 5_000;
const parse = (body: unknown) => DailyGoals.parse(body);

/** Daily goals: the user's todos for today or a later day, or what they did on a past one, beside a calendar to pick the day in. */
export function Daily({ spaces, day: asked }: { spaces: Spaces; day?: Day }) {
  const { value: goals, error, refresh } = usePolled("/api/daily", parse, POLL_MS);
  const content = usePaneZoom("content");
  const top = useRef<HTMLDivElement>(null);
  const show = (day: Day): Route => ({ view: "daily", ...(day !== goals?.today && { day }) });

  return (
    <section className="ms-space ms-daily" aria-label="Daily goals">
      <header className="ms-space-titlebar">
        <button type="button" className="ghost ms-daily-back" onClick={() => backTo(keepingNav(lastChat(spaces)))}>
          <Glyph name="back" />
          Back to chat
        </button>
      </header>
      {!goals ? (
        error ? (
          <ErrorState message={error} onRetry={() => void refresh()} />
        ) : (
          <LoadingState />
        )
      ) : (
        <div className="ms-daily-body ms-pane" {...content}>
          <div className="ms-daily-cols">
            <DayView key={asked ?? goals.today} goals={goals} day={asked ?? goals.today} refresh={refresh} top={top} />
            <Calendar
              goals={goals}
              selected={asked ?? goals.today}
              onPick={(day) => {
                navigate(keepingNav(show(day)));
                // On a phone the day is above the calendar.
                top.current?.scrollIntoView();
              }}
            />
          </div>
        </div>
      )}
    </section>
  );
}

type DayViewProps = {
  goals: DailyGoals;
  day: Day;
  refresh: () => Promise<unknown>;
  top: React.RefObject<HTMLDivElement | null>;
};

function DayView({ goals: { today, todos, days }, day, refresh, top }: DayViewProps) {
  const shown = todosOn(todos, day, today);
  return (
    <div className="ms-daily-day" ref={top}>
      <h1>{day === today ? `Today, ${dayName(day)}` : dayName(day)}</h1>
      {day >= today ? (
        <Todos todos={shown} day={day} today={today} refresh={refresh} />
      ) : (
        // Read again once the night's run has written it.
        <Entry key={String(days.includes(day))} day={day}>
          {shown.length > 0 && (
            <section>
              <h2>Todos you finished</h2>
              <ul>
                {shown.map((t) => (
                  <li key={t.id} className="ms-todo">
                    <Tick done />
                    <span>{t.text}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </Entry>
      )}
    </div>
  );
}
