import type { HostInfo } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { isMeatspaceHost } from "../meatspaceHost";
import { useMachineNeeds } from "../overview/overview";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { EnvironmentsPanels } from "./EnvironmentsPanels";
import { HostDialog } from "./HostDialog";
import { HostStatus } from "./HostStatus";
import { deleteHost, useHosts } from "./hosts";
import { useMachines } from "./machines";
import { Panel } from "./Panel";

/** What's open over the list: a host's dialog (or Add host's), or the question before removing one. */
type Open = { edit: HostInfo | "new" } | { remove: HostInfo };

/** The question before removing a machine that has the client, with what that doesn't do. */
function DeleteMachine({
  host,
  onDelete,
  onClose,
}: {
  host: HostInfo;
  onDelete: () => Promise<void>;
  onClose: () => void;
}) {
  const machine = useMachines().value?.machines.find((m) => m.name === host.name);
  const claude =
    machine?.claudeAccounts && !machine.connected
      ? " It's offline, so Claude there gets its own login back only then."
      : "";
  return (
    <ConfirmDelete
      name={host.name}
      what={`The client stays on ${host.name}. To remove it too, run ~/.local/bin/meatspace-client uninstall there.${claude}`}
      onDelete={onDelete}
      onClose={onClose}
    />
  );
}

type Props = {
  /** A heading, for where it isn't a section of its own. */
  title?: string;
  /** Leaves out Meatspace's own machine. */
  othersOnly?: boolean;
  /** Goes under the list, in its panel. */
  children?: ReactNode;
};

/** Admin › Hosts. */
export function HostsSection() {
  return (
    <>
      <HostsList />
      <EnvironmentsPanels />
    </>
  );
}

function HostRow({ host, onOpen }: { host: HostInfo; onOpen: () => void }) {
  const { short } = useMachineNeeds(host.name);
  const said = host.error ?? short;
  return (
    <Row icons={<HostStatus host={host} />} title={host.name} onOpen={onOpen}>
      {host.name}
      {said && <span className="ms-row-error"> · {said}</span>}
    </Row>
  );
}

/** This machine, then the other hosts agents can run on, with Add host. */
export function HostsList({ title, othersOnly, children }: Props) {
  const { list: hosts, error, refresh } = useHosts();
  const [open, setOpen] = useState<Open>();
  const close = () => {
    setOpen(undefined);
    refresh();
  };
  const remove = async ({ name }: HostInfo) => {
    await deleteHost(name);
    close();
  };

  return (
    <>
      <Panel title={title}>
        {error ? (
          <ErrorState message={error} onRetry={refresh} />
        ) : !hosts ? (
          <LoadingState />
        ) : (
          hosts
            .filter((h) => !(othersOnly && isMeatspaceHost(h.name)))
            .map((h) => <HostRow key={h.name} host={h} onOpen={() => setOpen({ edit: h })} />)
        )}
        <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen({ edit: "new" })}>
          Add host
        </Row>
        {children}
      </Panel>
      {open && "edit" in open && (
        <HostDialog
          host={open.edit === "new" ? undefined : open.edit}
          onDelete={(h) => setOpen({ remove: h })}
          onClose={close}
        />
      )}
      {open &&
        "remove" in open &&
        (open.remove.client && open.remove.roots.length > 0 ? (
          <DeleteMachine host={open.remove} onDelete={() => remove(open.remove)} onClose={close} />
        ) : (
          <ConfirmDelete name={open.remove.name} onDelete={() => remove(open.remove)} onClose={close} />
        ))}
    </>
  );
}
