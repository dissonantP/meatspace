import { SystemLoad, Usage, type UsageLimit } from "@meatspace/shared";
import { useState } from "react";
import { clock } from "../ui/time";
import { usePolled } from "../usePolled";
import { formatBytes, isHigh, percent } from "./numbers";
import { TaskManager } from "./TaskManager";
import { UsageDetails } from "./UsageDetails";

const parseUsage = (body: unknown) => Usage.parse(body);
const parseLoad = (body: unknown) => SystemLoad.parse(body);

/**
 * The bar along the bottom of the App: the plan's 5-hour and weekly usage (each only when the plan
 * has it), which open their details, and this machine's CPU and memory, which open the task manager.
 */
export function StatusBar() {
  const { value: usage } = usePolled("/api/usage", parseUsage, 60_000);
  const { value: load } = usePolled("/api/system", parseLoad, 5_000);
  const [managing, setManaging] = useState(false);
  const [detailing, setDetailing] = useState(false);
  const details = () => setDetailing(true);
  return (
    <>
      <footer className="ms-statusbar">
        {usage?.fiveHour && <Limit label="5-hour" limit={usage.fiveHour} onClick={details} />}
        {usage?.weekly && <Limit label="Weekly" limit={usage.weekly} onClick={details} />}
        {load && (
          <button
            type="button"
            className="ms-statusbar-load"
            title="Open the task manager"
            aria-haspopup="dialog"
            onClick={() => setManaging(true)}
          >
            <span>CPU {percent(load.cpu)}</span>
            <span aria-hidden>·</span>
            <span className="ms-statusbar-ram">
              RAM {formatBytes(load.memory.used)} used
              <span className="ms-statusbar-total"> of {formatBytes(load.memory.total)}</span>
            </span>
          </button>
        )}
      </footer>
      {/* Outside the bar, so the dialogs don't take on the bar's small, unwrapped text. */}
      {detailing && usage && <UsageDetails usage={usage} onClose={() => setDetailing(false)} />}
      {managing && <TaskManager onClose={() => setManaging(false)} />}
    </>
  );
}

/** A usage limit: its name, a meter, the share used and when it resets (on a phone, the time until then). */
function Limit({ label, limit, onClick }: { label: string; limit: UsageLimit; onClick: () => void }) {
  const at = limit.resetsAt ? new Date(limit.resetsAt) : undefined;
  return (
    <button
      type="button"
      className="ms-statusbar-limit"
      data-high={isHigh(limit) || undefined}
      title="Open the usage details"
      aria-haspopup="dialog"
      onClick={onClick}
    >
      <span>{label}</span>
      {/* Only a picture of the share beside it. */}
      <span className="ms-meter" aria-hidden>
        <span style={{ width: `${Math.min(limit.percent, 100)}%` }} />
      </span>
      <span className="ms-statusbar-percent">{percent(limit.percent)}</span>
      {at && (
        <>
          <span className="ms-statusbar-reset">· {resetTime(at)}</span>
          <span className="ms-statusbar-until" aria-hidden>
            · {timeUntil(at)}
          </span>
        </>
      )}
    </button>
  );
}

/** How long until `at`, as its largest unit: 40m, 4h or 3d. */
function timeUntil(at: Date): string {
  const minutes = Math.max(0, Math.round((at.getTime() - Date.now()) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  return hours < 24 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/** A reset time today as the time alone, otherwise with its weekday. */
function resetTime(at: Date): string {
  const time = clock(at);
  return at.toDateString() === new Date().toDateString()
    ? time
    : `${at.toLocaleDateString([], { weekday: "short" })} ${time}`;
}
