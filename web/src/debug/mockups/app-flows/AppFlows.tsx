import "./app-flows.css";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ChatFirst } from "./ChatFirst";
import { Dashboard } from "./Dashboard";
import { EditorTabs } from "./EditorTabs";
import { ThreePanes } from "./ThreePanes";
import { Timeline } from "./Timeline";
import { journeys, useWorld, type World } from "./world";

/** Proposals for the real App UI. Each walks the same five journeys on the same fake world. */
const proposals = {
  three: { name: "A. Three panes", View: ThreePanes },
  timeline: { name: "B. Item timeline", View: Timeline },
  chat: { name: "C. Chat first", View: ChatFirst },
  tabs: { name: "D. Editor tabs", View: EditorTabs },
  dashboard: { name: "E. Item dashboard", View: Dashboard },
};
type Id = keyof typeof proposals;
type Proposal = (props: { w: World; narrow: boolean }) => ReactNode;

/** Whether an element is phone-sized, so the Phone preview works on a desktop too. */
function useNarrow() {
  const ref = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setNarrow(el.clientWidth < 640));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, narrow] as const;
}

const smallQuery = "(max-width: 40rem)";
/** Whether the page itself is phone-sized: then the harness shrinks and the frame takes the whole screen. */
function useSmallScreen() {
  const [small, setSmall] = useState(() => matchMedia(smallQuery).matches);
  useEffect(() => {
    const mq = matchMedia(smallQuery);
    const on = () => setSmall(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return small;
}

/** One proposal on its own fresh world, with the journeys it has walked so far. */
function Run({ View, small }: { View: Proposal; small: boolean }) {
  const w = useWorld();
  const [ref, narrow] = useNarrow();
  const done = w.done.filter(Boolean).length;
  return (
    <>
      {small ? (
        <div className="af-journeys af-counter" title={journeys.join(", ")}>
          <b>
            {done}/{journeys.length}
          </b>
          <span>journeys</span>
        </div>
      ) : (
        <ol className="af-journeys">
          {journeys.map((j, i) => (
            <li key={j} data-done={w.done[i] || undefined}>
              <b>{w.done[i] ? "✓" : i + 1}</b> {j}
            </li>
          ))}
        </ol>
      )}
      <div ref={ref} className="af-host">
        <View w={w} narrow={narrow} />
      </div>
    </>
  );
}

export function AppFlows() {
  const [id, setId] = useState<Id>("three");
  const [phone, setPhone] = useState(false);
  const [run, setRun] = useState(0);
  const small = useSmallScreen();
  const ids = Object.keys(proposals) as Id[];
  return (
    <div className="af">
      <nav className="tabs">
        {small ? (
          <select value={id} onChange={(e) => setId(e.target.value as Id)} aria-label="Proposal">
            {ids.map((p) => (
              <option key={p} value={p}>
                {proposals[p].name}
              </option>
            ))}
          </select>
        ) : (
          ids.map((p) => (
            <button key={p} type="button" aria-pressed={id === p} onClick={() => setId(p)}>
              {proposals[p].name}
            </button>
          ))
        )}
        <span className="af-spacer" />
        {!small && (
          <>
            <button type="button" aria-pressed={!phone} onClick={() => setPhone(false)}>
              Desktop
            </button>
            <button type="button" aria-pressed={phone} onClick={() => setPhone(true)}>
              Phone
            </button>
          </>
        )}
        <button type="button" onClick={() => setRun(run + 1)}>
          Reset
        </button>
      </nav>
      <div className="af-device" data-phone={(phone && !small) || undefined}>
        <Run key={`${id}-${run}`} View={proposals[id].View} small={small} />
      </div>
    </div>
  );
}
