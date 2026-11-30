import type { Usage, UsageLimit } from "@meatspace/shared";
import { Dialog } from "../ui/Dialog";
import { clock, day } from "../ui/time";
import { isHigh, percent } from "./numbers";

/** The plan's limits in full: the share of each used and the date and time it resets. */
export function UsageDetails({ usage, onClose }: { usage: Usage; onClose: () => void }) {
  return (
    <Dialog title="Usage" narrow onClose={onClose}>
      <dl className="ms-usage">
        {usage.fiveHour && <LimitDetails label="5-hour" limit={usage.fiveHour} />}
        {usage.weekly && <LimitDetails label="Weekly" limit={usage.weekly} />}
      </dl>
    </Dialog>
  );
}

function LimitDetails({ label, limit }: { label: string; limit: UsageLimit }) {
  return (
    <>
      <dt>{label}</dt>
      <dd data-high={isHigh(limit) || undefined}>
        <span className="ms-usage-percent">{percent(limit.percent)} used</span>
        {limit.resetsAt && <Resets iso={limit.resetsAt} />}
      </dd>
    </>
  );
}

/** When a limit resets: its date with the weekday, then the time; each stays whole. */
function Resets({ iso }: { iso: string }) {
  return (
    <span className="ms-usage-resets">
      Resets <span>{day(iso, { weekday: true })},</span> <span>{clock(new Date(iso))}</span>
    </span>
  );
}
