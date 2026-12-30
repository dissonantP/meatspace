import type { Environment, EnvironmentList } from "@meatspace/shared";
import { useState } from "react";
import { deleteEnvironment, useEnvironments } from "../environments";
import { Link } from "../Link";
import { useMachineNeeds } from "../overview/overview";
import { EnvironmentProgress, stepText } from "../spaces/EnvironmentStatus";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { EmptyState, ErrorState } from "../ui/StatePatterns";
import { Status } from "../ui/Status";
import { machineStatus } from "./HostStatus";
import { useHosts } from "./hosts";
import { KindDialog } from "./KindDialog";
import { ListRow } from "./ListRow";
import { MachineDialogs, type MachineOpen } from "./MachineDialogs";
import { useMachines } from "./machines";
import { NewButton, Panel } from "./Panel";
import { sentence } from "./sentence";
import { useLinkedItem } from "./useLinkedItem";

type Kind = EnvironmentList["kinds"][number];
/** What's open over the lists: a kind's dialog, an environment's, or the question before deleting one. */
type Open = { kind: Kind | "new" } | { environment: string } | { remove: Environment };

const spacesOf = ({ spaces }: Environment) => spaces.map((s) => s.name).join(", ") || "No space";

/** An environment's row: the spaces on it and what's wrong with its machine, then how far it is. */
function EnvironmentRow({ environment: e, onOpen }: { environment: Environment; onOpen: () => void }) {
  const { needs, short } = useMachineNeeds(e.name);
  const host = useHosts().list?.find((h) => h.name === e.name);
  const machine = useMachines().value?.machines.find((m) => m.name === e.name);
  // Once it's made, how it stands is how its machine does: asleep and offline too.
  const status =
    e.state === "ready" && host
      ? machineStatus(host, needs, machine && !!machine.lastSeen)
      : { kind: e.state === "failed" ? ("bad" as const) : ("off" as const), word: stepText(e) };
  const error = host?.error?.endsWith("client isn't connected") ? undefined : host?.error;
  // That it failed is in the status column.
  const said = error ?? (short && short !== "environment failed" ? sentence(short) : undefined);
  return (
    <ListRow
      title={e.name}
      onOpen={onOpen}
      name={e.name}
      detail={[spacesOf(e), said].filter(Boolean).join(" · ")}
      status={<Status {...status} />}
    />
  );
}

/** Admin › Ephemeral environments: the environments there are, and their types. */
export function EnvironmentsPanels({ item }: { item?: string | undefined }) {
  const { value, error, refresh } = useEnvironments();
  const [open, setOpen] = useState<Open>();
  // One that isn't made yet, or failed to be, is its own dialog's matter; a made one's is its machine's.
  useLinkedItem(item, value?.environments.find((e) => e.name === item && e.state !== "ready")?.name, (environment) =>
    setOpen({ environment }),
  );
  const close = () => {
    setOpen(undefined);
    void refresh();
  };
  const shown =
    open && "environment" in open ? value?.environments.find((e) => e.name === open.environment) : undefined;
  // Each environment is a machine too: what's set for a machine is set in its own dialog.
  const hosts = useHosts();
  const host = hosts.list?.find((h) => h.name === shown?.name);
  const [machine, setMachineOpen] = useState<MachineOpen>();
  const setMachine = (to: MachineOpen) => {
    setOpen(undefined);
    setMachineOpen(to);
  };
  return (
    <>
      <Panel title="Environments">
        {error && <ErrorState message={error} onRetry={() => void refresh()} />}
        {value?.environments.length === 0 && (
          <EmptyState label="None yet. Pick a type as a new space's machine to make one." />
        )}
        {value?.environments.map((e) => (
          <EnvironmentRow key={e.name} environment={e} onOpen={() => setOpen({ environment: e.name })} />
        ))}
      </Panel>
      <Panel
        title="Types"
        about="What an environment is made with: your vendor's commands."
        action={<NewButton label="Add type" onClick={() => setOpen({ kind: "new" })} />}
      >
        {value?.kinds.length === 0 && <EmptyState label="No types yet" />}
        {value?.kinds.map((k) => (
          <ListRow key={k.name} title={k.name} onOpen={() => setOpen({ kind: k })} name={k.name} />
        ))}
      </Panel>
      {open && "kind" in open && <KindDialog kind={open.kind === "new" ? undefined : open.kind} onClose={close} />}
      {shown && (
        <Dialog
          title={shown.name}
          onClose={close}
          // Refused while a space is on it, so it's done from the space.
          footer={
            <>
              {shown.spaces.length === 0 && shown.state === "ready" && (
                <DeleteButton onClick={() => setOpen({ remove: shown })} />
              )}
              {host && (
                <button type="button" onClick={() => setMachine({ edit: host })}>
                  Machine settings
                </button>
              )}
            </>
          }
        >
          <p className="ms-dialog-text">{shown.kind}</p>
          {shown.spaces.map((s) => (
            <Link key={s.id} to={{ view: "space", space: s.id }}>
              {s.name}
            </Link>
          ))}
          <EnvironmentProgress
            environment={shown}
            onChange={() => void refresh()}
            onDelete={shown.spaces.length === 0 ? () => setOpen({ remove: shown }) : undefined}
          />
        </Dialog>
      )}
      {machine && (
        <MachineDialogs
          open={machine}
          onOpen={setMachineOpen}
          onClose={() => {
            setMachineOpen(undefined);
            hosts.refresh();
            void refresh();
          }}
        />
      )}
      {open && "remove" in open && (
        <ConfirmDelete
          name={open.remove.name}
          what="Everything on it is lost."
          onDelete={async () => {
            await deleteEnvironment(open.remove.name);
            close();
          }}
          onClose={close}
        />
      )}
    </>
  );
}
