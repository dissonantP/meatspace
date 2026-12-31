import { InstructionFile, type MachineInfo } from "@meatspace/shared";
import { useState } from "react";
import { api, postJson, putJson } from "../api";
import { Link } from "../Link";
import { meatspaceHost } from "../meatspaceHost";
import { active, ownFilesOf, useOverview } from "../overview/overview";
import { TurnOn } from "../overview/TurnOn";
import { UseShared } from "../overview/UseShared";
import { useAutosavedFile } from "../ui/autosave";
import { Dialog } from "../ui/Dialog";
import { ReloadButton, SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { DifferencesDialog } from "./DifferencesDialog";
import { ListRow } from "./ListRow";
import { useMachines } from "./machines";
import { Panel } from "./Panel";
import { sentence } from "./sentence";

const url = (name: string) => `/api/machines/${encodeURIComponent(name)}/instructions`;

/** How sharing with the machine stands, in a few words. */
function sharingOf({ connected, sharedInstructions, shared }: MachineInfo): string {
  if (!connected) return "not connected";
  if (sharedInstructions === undefined) return "its client needs an update";
  if (!sharedInstructions) return "sharing is off";
  if (shared?.error) return "couldn't send";
  const differ = shared?.kept?.length;
  const left = shared?.left?.length;
  return [differ && `${differ} of its own kept`, left && `${left} held back`].filter(Boolean).join(", ") || "in step";
}

/** Each machine's own instructions, added to the shared ones there; shown once there's another machine. */
export function MachineInstructions() {
  const { value, error, refresh } = useMachines();
  const [open, setOpen] = useState<string>();
  const [comparing, setComparing] = useState<string>();
  const overview = useOverview().value;
  if (error && !value)
    return (
      <Panel title="Each machine's own instructions">
        <ErrorState message={error} onRetry={refresh} />
      </Panel>
    );
  if (!value?.machines.length) return null;
  const needs = active(overview?.needs);
  const said = (name: string) => needs.filter((n) => n.machine === name).map((n) => n.short);
  const rows = [
    { name: meatspaceHost(), detail: "The main machine" },
    ...value.machines.map((m) => ({ name: m.name, detail: sentence(said(m.name).join(", ") || sharingOf(m)) })),
  ];
  return (
    <>
      <Panel
        title="Each machine's own instructions"
        about="Extra instructions only agents on that machine read, after the shared ones. Another machine gets them once sharing is on for it."
      >
        {rows.map(({ name, detail }) => (
          <ListRow key={name} title={`${name}: ${detail}`} onOpen={() => setOpen(name)} name={name} detail={detail} />
        ))}
      </Panel>
      {open && (
        <OwnDialog
          name={open}
          machine={value.machines.find((m) => m.name === open)}
          onClose={() => setOpen(undefined)}
          done={() => void refresh()}
          compare={() => {
            // In place of the machine's own dialog.
            setComparing(open);
            setOpen(undefined);
          }}
        />
      )}
      {comparing && <KeptDifferences machine={comparing} onClose={() => setComparing(undefined)} />}
    </>
  );
}

/** How all a machine kept as its own differs. */
function KeptDifferences({ machine, onClose }: { machine: string; onClose: () => void }) {
  const { value, refresh } = useOverview();
  const { take, all } = ownFilesOf(value?.needs, machine);
  return (
    <DifferencesDialog
      machine={machine}
      of={{ paths: all.length ? all : take }}
      take={take}
      all={all}
      keep={() => postJson("/api/overview/dismiss", { id: `own-files:${machine}` })}
      onClose={() => {
        void refresh();
        onClose();
      }}
    />
  );
}

type OwnProps = {
  name: string;
  machine?: MachineInfo | undefined;
  onClose: () => void;
  done: () => void;
  compare: () => void;
};

/** One machine's own instructions, saved as they're typed, over how sharing with it stands. */
function OwnDialog({ name, machine, onClose, done, compare }: OwnProps) {
  const { draft, setDraft, loadError, state, reload, flush } = useAutosavedFile({
    load: async () => InstructionFile.parse(await (await api(url(name))).json()),
    save: async (body: string, file: InstructionFile) =>
      InstructionFile.parse(await (await putJson(url(name), { body }, { "if-match": file.version })).json()),
    toDraft: (f: InstructionFile) => f.body,
  });
  return (
    <Dialog
      title={`${name}'s own instructions`}
      onClose={() => void flush().finally(onClose)}
      footer={draft !== undefined && <SaveStatus state={state} action={<ReloadButton onClick={reload} />} />}
    >
      <p className="ms-dialog-text">
        Only agents on {name} get these, with the shared instructions. Where the two disagree, these win.
      </p>
      {loadError ? (
        <ErrorState message={loadError} onRetry={reload} />
      ) : draft === undefined ? (
        <LoadingState />
      ) : (
        <textarea
          className="ms-mono ms-own-instructions"
          aria-label={`Instructions of ${name}'s own`}
          rows={8}
          placeholder={`Nothing extra for ${name} yet`}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
      )}
      {machine && <Sharing machine={machine} done={done} compare={() => void flush().finally(compare)} />}
    </Dialog>
  );
}

/** Whether the machine gets the shared instructions, and what of them it doesn't have as they are here. */
type SharingProps = { machine: MachineInfo; done: () => void; compare: () => void };

function Sharing({ machine, done, compare }: SharingProps) {
  const { name, connected, sharedInstructions, shared } = machine;
  const kept = shared?.kept ?? [];
  const left = shared?.left ?? [];
  const { take, all } = ownFilesOf(useOverview().value?.needs, name);
  const replaceable = all.length || take.length;
  if (!connected) return <p className="ms-dialog-text">It gets them when it's connected.</p>;
  if (sharedInstructions === undefined)
    return (
      <p className="ms-dialog-text">
        <Link to={{ view: "admin", section: "hosts", item: name }}>Update its client</Link> to share instructions with
        it.
      </p>
    );
  if (!sharedInstructions)
    return (
      <>
        <p className="ms-dialog-text">
          Sharing is off, so none of this reaches it. Once it's on, Meatspace can run anything on {name}, through the
          Claude sessions there.
        </p>
        <TurnOn machine={name} what="text" done={done} />
      </>
    );
  return (
    <>
      {shared?.error && <ErrorState message={`Couldn't send: ${shared.error}`} />}
      {kept.length > 0 && (
        <>
          <Paths title="Its own versions, kept as they are" items={kept.map((k) => ({ path: k.path }))} />
          {replaceable > 0 && (
            <>
              {machine.showsOwn && (
                <button type="button" onClick={compare}>
                  Show differences
                </button>
              )}
              <UseShared
                machine={name}
                take={take}
                all={all}
                label={replaceable === 1 ? "Use the shared one" : "Use the shared ones"}
                done={done}
              />
              <p className="ms-dialog-text">A copy of each replaced file stays on {name}.</p>
            </>
          )}
        </>
      )}
      {left.length > 0 && <Paths title="Held back" items={left} />}
    </>
  );
}

const Paths = ({ title, items }: { title: string; items: { path: string; why?: string }[] }) => (
  <fieldset className="ms-field ms-paths">
    <legend>{title}</legend>
    <ul>
      {items.map(({ path, why }) => (
        <li key={path}>
          <code>{path}</code>
          {why && <span> · {why}</span>}
        </li>
      ))}
    </ul>
  </fieldset>
);
