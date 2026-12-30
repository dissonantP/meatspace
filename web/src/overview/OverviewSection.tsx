import type { Overview } from "@meatspace/shared";
import { useRef } from "react";
import { Panel } from "../admin/Panel";
import { sentence } from "../admin/sentence";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { Status } from "../ui/Status";
import { useUpdateInfo, VersionPanel } from "../updates/VersionPanel";
import { NeedRow } from "./NeedRow";
import { active, useOverview } from "./overview";
import "./overview.css";

/** A line's status, in the words every page uses. */
function working({ ok, label, detail }: Overview["working"][number]): { kind: "ok" | "off"; word: string } {
  // Asleep ones don't count against the machines' tick.
  if (ok && label === "Machines" && detail.startsWith("0 of")) return { kind: "off", word: "Asleep" };
  if (ok)
    return { kind: "ok", word: label === "Machines" ? "Connected" : label === "Agent CLIs" ? "Logged in" : "Ready" };
  return { kind: "off", word: detail.includes("offline") ? "Some offline" : "Not tested" };
}

/** Admin › Overview: what needs the user, each with its button, then how what was looked at stands. */
export function OverviewSection({ item }: { item?: string | undefined }) {
  const { value, error, refresh } = useOverview();
  const seen = useRef(new Set<string>());
  const update = useUpdateInfo();
  if (!value) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  // One the user left as it is shows only when a link names it.
  const needs = value.needs.filter((n) => !n.dismissed || n.id === item);
  // Not for one that was here and has just been fixed.
  for (const n of value.needs) seen.current.add(n.id);
  const gone = item !== undefined && !seen.current.has(item);
  // One filled button on the page: the first of the first row that fixes something, in the order the list has.
  const first = needs.find((n) => n.actions.some((a) => a.do !== "dismiss"))?.id;
  const version = <VersionPanel update={update} need={needs.find((n) => n.id === "update:meatspace")} />;
  // While it updates, how that goes is what was just asked for.
  const updating = update.value?.run?.state === "running";
  return (
    <>
      {updating && version}
      {error && <ErrorState message={error} onRetry={refresh} />}
      {gone && <p className="ms-need-gone">What that link was about doesn't need you any more.</p>}
      <Panel title="Needs you">
        {needs.length ? (
          <ul className="ms-needs">
            {needs.map((need) => (
              <NeedRow key={need.id} need={need} linked={need.id === item} first={need.id === first} />
            ))}
          </ul>
        ) : (
          <EmptyState icon="check" label={active(value.needs).length ? "" : "Nothing needs you"} />
        )}
      </Panel>
      {value.working.length > 0 && (
        <Panel title="Status">
          <ul className="ms-working">
            {value.working.map((line) => (
              <li key={line.label}>
                <span>
                  <span className="ms-item-name">{line.label}</span>{" "}
                  <span className="ms-item-detail">{sentence(line.detail)}</span>
                </span>
                <span className="ms-item-status">
                  <Status {...working(line)} />
                </span>
              </li>
            ))}
          </ul>
        </Panel>
      )}
      {!updating && version}
    </>
  );
}
