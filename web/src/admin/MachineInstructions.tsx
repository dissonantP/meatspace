import { InstructionFile, type MachineInfo } from "@meatspace/shared";
import { useState } from "react";
import { api, errorText, postJson, putJson } from "../api";
import { meatspaceHost } from "../meatspaceHost";
import { useAutosavedFile } from "../ui/autosave";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ReloadButton, SaveStatus } from "../ui/SaveStatus";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { CLIENT, ToCopy } from "./MachineStatus";
import { useMachines } from "./machines";
import { Panel } from "./Panel";

const url = (name: string) => `/api/machines/${encodeURIComponent(name)}/instructions`;
const COMMAND = `${CLIENT} shared-instructions`;

/** How sharing with the machine stands, in a few words. */
function sharingOf({ connected, sharedInstructions, shared }: MachineInfo): string {
  if (!connected) return "not connected";
  if (sharedInstructions === undefined) return "its client needs an update";
  if (!sharedInstructions) return "sharing is off";
  if (shared?.error) return "couldn't send";
  const differ = shared?.kept?.length;
  const left = shared?.left?.length;
  return [differ && `${differ} of its own kept`, left && `${left} left out`].filter(Boolean).join(", ") || "in step";
}

/** Each machine's own instructions, added to the shared ones there; shown once there's another machine. */
export function MachineInstructions() {
  const { value, error, refresh } = useMachines();
  const [open, setOpen] = useState<string>();
  if (error && !value)
    return (
      <Panel title="Each machine's own instructions">
        <ErrorState message={error} onRetry={refresh} />
      </Panel>
    );
  if (!value?.machines.length) return null;
  const rows = [
    { name: meatspaceHost(), detail: "Meatspace's machine" },
    ...value.machines.map((m) => ({ name: m.name, detail: sharingOf(m) })),
  ];
  return (
    <>
      <Panel title="Each machine's own instructions">
        {rows.map(({ name, detail }) => (
          <Row key={name} icons={<Icon name="file" />} title={`${name}: ${detail}`} onOpen={() => setOpen(name)}>
            {name} <span className="ms-row-detail">· {detail}</span>
          </Row>
        ))}
      </Panel>
      {open && (
        <OwnDialog
          name={open}
          machine={value.machines.find((m) => m.name === open)}
          onClose={() => setOpen(undefined)}
        />
      )}
    </>
  );
}

type OwnProps = { name: string; machine?: MachineInfo | undefined; onClose: () => void };

/** One machine's own instructions, saved as they're typed, over how sharing with it stands. */
function OwnDialog({ name, machine, onClose }: OwnProps) {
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
      {machine && <Sharing machine={machine} />}
    </Dialog>
  );
}

const replaceLabel = (paths: string[]) =>
  paths.length === 1
    ? `Replace ${paths[0]} with the shared one`
    : `Replace ${paths.length} text files with the shared ones`;

/** Whether the machine gets the shared instructions, and what of them it doesn't have as they are here. */
function Sharing({ machine }: { machine: MachineInfo }) {
  const { name, connected, sharedInstructions, shared } = machine;
  const [taking, setTaking] = useState(false);
  const [takeError, setTakeError] = useState<string>();
  const kept = shared?.kept ?? [];
  const left = shared?.left ?? [];
  const takeable = kept.filter((k) => k.take).map((k) => k.path);
  const take = () => {
    setTaking(true);
    setTakeError(undefined);
    postJson(`/api/machines/${encodeURIComponent(name)}/take`, { paths: takeable })
      .catch((e) => setTakeError(errorText(e)))
      .finally(() => setTaking(false));
  };
  if (!connected) return <p className="ms-dialog-text">It gets them when it's connected.</p>;
  if (sharedInstructions === undefined)
    return <p className="ms-dialog-text">Update its client, in Hosts, to share instructions with it.</p>;
  if (!sharedInstructions)
    return (
      <>
        <p className="ms-dialog-text">
          Sharing is off, so none of this reaches it. Once it's on, a hacked Meatspace could also steer the Claude
          sessions you start yourself on {name}.
        </p>
        <ToCopy label={`To turn it on, run on ${name}`} text={`${COMMAND} on`} />
      </>
    );
  return (
    <>
      {shared?.error && <ErrorState message={`Couldn't send: ${shared.error}`} />}
      {kept.length > 0 && (
        <>
          <Paths title="Its own versions, kept as they are" items={kept.map((k) => ({ path: k.path }))} />
          {takeable.length > 0 && (
            <button type="button" className="ms-take" disabled={taking} onClick={take}>
              {taking ? "Replacing…" : replaceLabel(takeable)}
            </button>
          )}
          {takeable.length < kept.length && (
            <ToCopy
              label={`To replace ${takeable.length ? "the rest too" : "them"}, run on ${name}`}
              text={`${COMMAND} take`}
            />
          )}
          <p className="ms-dialog-text">A copy of each replaced file stays on {name}.</p>
          {takeError && <ErrorState message={takeError} />}
        </>
      )}
      {left.length > 0 && <Paths title="Left out" items={left} />}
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
