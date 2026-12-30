import { useRef } from "react";
import { Panel } from "../admin/Panel";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { StatusMark } from "../ui/StatusMark";
import { useUpdateInfo, VersionPanel } from "../updates/VersionPanel";
import { NeedRow } from "./NeedRow";
import { active, useOverview } from "./overview";
import "./overview.css";

/** Admin › Overview: what needs the user, each with its button, then what was looked at and works. */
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
              <NeedRow key={need.id} need={need} linked={need.id === item} />
            ))}
          </ul>
        ) : (
          <EmptyState icon="check" label={active(value.needs).length ? "" : "Nothing needs you"} />
        )}
      </Panel>
      {value.working.length > 0 && (
        <Panel title="Working">
          <ul className="ms-working">
            {value.working.map((line) => (
              <li key={line.label}>
                <StatusMark tone={line.ok ? "ok" : "unknown"} label={line.ok ? "Works" : "Not all checked"} />
                <span>
                  {line.label} <span className="ms-row-detail">· {line.detail}</span>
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
