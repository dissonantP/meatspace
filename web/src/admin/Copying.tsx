import { SHARED_TYPES, type SharedType, type Sharing } from "@meatspace/shared";
import { useEffect, useRef, useState } from "react";
import { errorText, putJson } from "../api";
import { Dialog } from "../ui/Dialog";
import { Select } from "../ui/Field";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { Panel } from "./Panel";
import { SettingsHooks } from "./SettingsHooks";
import { sentence } from "./sentence";
import { OK_CHOICES, okChoice, SHARING_POLL_MS, useSharing } from "./sharing";
import { useTaking } from "./taking";
import "./sharing.css";

/** The part of the page that an address names to open "Not copied". */
const NOT_COPIED = "not-copied";

/**
 * What holds for copying as a whole: what needs the user's OK first, the hooks that can't be copied as they are, and
 * the files that aren't. What each machine and link gets is on its own page. Nothing with none of those to copy to or
 * from.
 */
export function Copying({ part }: { part?: string | undefined }) {
  const sharing = useSharing(SHARING_POLL_MS.page);
  const taking = useTaking(SHARING_POLL_MS.page);
  const value = sharing.value;
  if (!value) return sharing.error ? <ErrorState message={sharing.error} onRetry={sharing.refresh} /> : null;
  if (!taking.value && !taking.error) return null;
  const machines = value.machines.length > 0;
  // Unknown counts as linked: the confirmation mustn't leave links out.
  const linked = !taking.value || taking.value.links.length > 0;
  // With no machine to send to, the choice is for what's copied from links.
  const reviewed = machines ? value.reviewed : taking.value?.reviewed;
  return (
    <>
      {taking.error && !machines && <ErrorState message={taking.error} onRetry={taking.refresh} />}
      {reviewed && (machines || linked) && (
        <NeedsOk
          reviewed={reviewed}
          machines={machines}
          linked={linked}
          refresh={() => Promise.all([sharing.refresh(), taking.refresh()])}
        />
      )}
      {value.settingsHooks.length > 0 && (
        <Panel title="Hooks in your settings file" about="These aren't copied. Open one to make it copyable.">
          <SettingsHooks hooks={value.settingsHooks} onMoved={sharing.refresh} />
        </Panel>
      )}
      {value.left.length > 0 && <NotCopied left={value.left} open={part === NOT_COPIED} />}
    </>
  );
}

type NeedsOkProps = {
  reviewed: Sharing["reviewed"];
  machines: boolean;
  linked: boolean;
  refresh: () => Promise<unknown>;
};

/** The one setting over the per-type choices: changed only by picking one, and asked about where it stops asking. */
function NeedsOk({ reviewed, machines, linked, refresh }: NeedsOkProps) {
  const now = okChoice(reviewed);
  const [failed, setFailed] = useState<string>();
  // What was picked, shown while it's saved type by type.
  const [saving, setSaving] = useState<string>();
  const [asking, setAsking] = useState<{ value: string; stops: SharedType[] }>();
  /** `stops`: what the user was told stops asking; nothing else does. */
  const save = async (value: string, stops: readonly SharedType[] = []) => {
    const types: readonly SharedType[] = OK_CHOICES.find((c) => c.value === value)?.types ?? [];
    setFailed(undefined);
    setSaving(value);
    // Those that start asking first, so nothing goes out unasked in between.
    const changes = SHARED_TYPES.map((t) => ({ type: t.id, on: types.includes(t.id) }))
      .filter(({ type, on }) => now.ids.includes(type) !== on && (on || stops.includes(type)))
      .sort((a, b) => Number(b.on) - Number(a.on));
    try {
      for (const change of changes) await putJson("/api/sharing/review", change);
    } catch (e) {
      setFailed(errorText(e));
    }
    await refresh();
    setSaving(undefined);
  };
  const pick = (value: string) => {
    const types: readonly SharedType[] | undefined = OK_CHOICES.find((c) => c.value === value)?.types;
    // One pick at a time.
    if (!types || value === now.value || saving !== undefined) return;
    const stops = now.ids.filter((id) => !types.includes(id));
    if (stops.length) setAsking({ value, stops });
    else void save(value);
  };
  const options = OK_CHOICES.map(({ value, label }) => ({ value: value as string, label: label as string }));
  if (now.value === "some") options.push({ value: "some", label: now.some });
  return (
    <Panel title="Copying">
      <div className="ms-settings ms-needs-ok">
        <Select
          label="What needs your OK"
          hint="What needs your OK is copied only once you give it, on the Overview: to your other machines, or here from a link. Hooks and workflows run commands."
          options={options}
          value={saving ?? now.value}
          onChange={pick}
        />
      </div>
      {failed && <ErrorState message={failed} />}
      {asking && (
        <StopAsking
          stops={asking.stops}
          machines={machines}
          linked={linked}
          onStop={() => {
            void save(asking.value, asking.stops);
            setAsking(undefined);
          }}
          onClose={() => setAsking(undefined)}
        />
      )}
    </Panel>
  );
}

type StopProps = {
  stops: SharedType[];
  machines: boolean;
  linked: boolean;
  onStop: () => void;
  onClose: () => void;
};

/** "hooks and workflows", "instructions, skills and roles". */
function named(types: { label: string }[]) {
  const words = types.map((t) => t.label.toLowerCase());
  return words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? "");
}

/** What no longer waiting for an OK gives up, before it's done. */
function StopAsking({ stops, machines, linked, onStop, onClose }: StopProps) {
  const types = SHARED_TYPES.filter((t) => stops.includes(t.id));
  const code = named(types.filter((t) => t.runsCode));
  const text = named(types.filter((t) => !t.runsCode));
  return (
    <Dialog
      title={`Stop asking about ${named(types)}?`}
      narrow
      danger
      primary="Stop asking"
      onPrimary={onStop}
      onClose={onClose}
    >
      {machines && code && (
        <p className="ms-dialog-text">
          Your {code} on the main machine will then run on your other machines without you seeing them first, whoever
          wrote them, agents included.
        </p>
      )}
      {machines && text && (
        <p className="ms-dialog-text">
          Changes to your {text}, by agents too, will then reach your other machines without you seeing them, and agents
          there follow them.
        </p>
      )}
      {linked && (
        <p className="ms-dialog-text">
          {sentence(named(types))} from a linked Meatspace will then {code ? "run" : "be used"} here without you seeing
          them first.
        </p>
      )}
      <p className="ms-dialog-text">
        What's waiting for your OK on these is copied right away, removals too
        {linked && ", except where it would replace something of yours"}.
      </p>
    </Dialog>
  );
}

/** Each file here that isn't copied, and why: closed to a count, unless the address names it. */
function NotCopied({ left, open }: { left: Sharing["left"]; open: boolean }) {
  const details = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    if (!open || !details.current) return;
    details.current.open = true;
    details.current.scrollIntoView({ block: "center" });
  }, [open]);
  return (
    <Panel title="Not copied">
      <details ref={details} className="ms-not-copied ms-whole-rows">
        <summary>{left.length === 1 ? "1 file" : `${left.length} files`}</summary>
        {left.map(({ path, why }) => (
          <Row key={path} icons={<Icon name="slash" />}>
            {path} <span className="ms-row-detail">· {sentence(why)}</span>
          </Row>
        ))}
      </details>
    </Panel>
  );
}
