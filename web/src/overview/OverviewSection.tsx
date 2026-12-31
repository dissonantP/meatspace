import { HOME_SPACE_ID, type Overview } from "@meatspace/shared";
import { useRef, useState } from "react";
import { Panel, Setting } from "../admin/Panel";
import { sentence } from "../admin/sentence";
import { navigate } from "../route";
import { NewSpaceForm } from "../spaces/NewSpaceForm";
import type { Spaces } from "../spaces/spaces";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { Status } from "../ui/Status";
import { useUpdateInfo, VersionPanel } from "../updates/VersionPanel";
import { NeedRow } from "./NeedRow";
import { active, useOverview } from "./overview";
import "./overview.css";

/** A line's status, in the words every page uses. */
function working({ ok, label, detail }: Overview["working"][number]): { kind: "ok" | "bad" | "off"; word: string } {
  // Asleep ones don't count against the machines' tick.
  if (ok && label === "Machines" && detail.startsWith("0 of")) return { kind: "off", word: "Asleep" };
  if (ok)
    return { kind: "ok", word: label === "Machines" ? "Connected" : label === "Agent CLIs" ? "Logged in" : "Ready" };
  // Each of the line's parts ends in what its machines are, the worst of which is the status.
  const some = (what: string) => new RegExp(` ${what}( ·|$)`).test(detail);
  if (some("failed to connect")) return { kind: "bad", word: "Some failed" };
  if (some("offline")) return { kind: "off", word: "Some offline" };
  return { kind: "off", word: some("stopped") ? "Some stopped" : "Not tested" };
}

/** Where to begin, on an install with no space yet. */
function FirstSpace({ spaces }: { spaces: Spaces }) {
  const [adding, setAdding] = useState(false);
  return (
    <Panel title="Get started" about="A space is a place for one job, with its own agent to chat with.">
      <Setting name="You have no spaces yet">
        <button type="button" className="primary" onClick={() => setAdding(true)}>
          New space
        </button>
      </Setting>
      {adding && (
        <NewSpaceForm
          spaces={spaces}
          parent={HOME_SPACE_ID}
          onClose={() => setAdding(false)}
          onCreated={async ({ id }) => {
            await spaces.refresh();
            navigate({ view: "space", space: id });
          }}
        />
      )}
    </Panel>
  );
}

/** Admin › Overview: what needs the user, each with its button, then how what was looked at stands. */
export function OverviewSection({ item, spaces }: { item?: string | undefined; spaces: Spaces }) {
  const { value, error, refresh } = useOverview();
  const seen = useRef(new Set<string>());
  const update = useUpdateInfo();
  if (!value) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  // One the user left as it is shows only when a link names it.
  const needs = value.needs.filter((n) => !n.dismissed || n.id === item);
  // Not for one that was here and has just been fixed.
  for (const n of value.needs) seen.current.add(n.id);
  const gone = item !== undefined && !seen.current.has(item);
  // With no space but Home, that's where to begin.
  const fresh = spaces.spaces?.length === 1;
  // One filled button on the page: New space while it's there, else the first of the first row that fixes something,
  // in the order the list has.
  const first = fresh ? undefined : needs.find((n) => n.actions.some((a) => a.do !== "dismiss"))?.id;
  const version = <VersionPanel update={update} need={needs.find((n) => n.id === "update:meatspace")} />;
  // While it updates, how that goes is what was just asked for.
  const updating = update.value?.run?.state === "running";
  return (
    <>
      {updating && version}
      {error && <ErrorState message={error} onRetry={refresh} />}
      {gone && <p className="ms-need-gone">What that link was about doesn't need you any more.</p>}
      {fresh && <FirstSpace spaces={spaces} />}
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
