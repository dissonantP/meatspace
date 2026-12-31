import type { HostInfo } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { useEnvironments } from "../environments";
import { isMeatspaceHost } from "../meatspaceHost";
import { useMachineNeeds } from "../overview/overview";
import { navigate } from "../route";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { Status } from "../ui/Status";
import { AgentsAcrossSwitch } from "./AgentsAcrossSwitch";
import { EnvironmentsPanels } from "./EnvironmentsPanels";
import { hostError, hostStopped, machineStatus } from "./HostStatus";
import { useHosts } from "./hosts";
import { ListRow } from "./ListRow";
import { MachineDialogs, type MachineOpen } from "./MachineDialogs";
import { useMachines } from "./machines";
import { NewButton, Panel } from "./Panel";
import { sentence } from "./sentence";

type Props = {
  /** A heading, for where it isn't the page's other machines. */
  title?: string;
  /** Leaves out Meatspace's own machine. */
  othersOnly?: boolean;
  /** Machines listed elsewhere: the ephemeral environments. */
  without?: readonly string[];
  /** Goes under the list, in its panel. */
  children?: ReactNode;
  /** Opens a machine's own page; without it (first run), its settings open over the list. */
  onOpenHost?: (name: string) => void;
};

/** A machine's own page. */
const openPage = (name: string) => navigate({ view: "admin", section: "hosts", item: name });

/** Admin › Ephemeral environments: they and their types, then the other machines, apart, and the main one. */
export function HostsSection() {
  const environments = useEnvironments().value?.environments;
  return (
    <>
      <EnvironmentsPanels />
      <HostsList othersOnly without={environments?.map((e) => e.name) ?? []} onOpenHost={openPage}>
        <AgentsAcrossSwitch />
      </HostsList>
      <MainMachine />
    </>
  );
}

function HostRow({ host, onOpen }: { host: HostInfo; onOpen: () => void }) {
  const { needs, short } = useMachineNeeds(host.name);
  const machine = useMachines().value?.machines.find((m) => m.name === host.name);
  const status = machineStatus(host, needs, machine && !!machine.lastSeen);
  const error = host.error?.endsWith("client isn't connected") ? undefined : hostError(host);
  return (
    <ListRow
      title={host.name}
      onOpen={onOpen}
      name={host.name}
      detail={error ?? (short && sentence(short))}
      detailClass={error && !hostStopped(host) ? "ms-row-error" : undefined}
      // The main machine is in use whether or not anyone has tested it.
      status={!(isMeatspaceHost(host.name) && status.word === "Not tested") && <Status {...status} />}
    />
  );
}

/** The machine Meatspace runs on, which isn't one of the others. */
function MainMachine() {
  const main = useHosts().list?.find((h) => isMeatspaceHost(h.name));
  if (!main) return null;
  return (
    <Panel title="Main machine" about="The one Meatspace runs on.">
      <HostRow host={main} onOpen={() => openPage(main.name)} />
    </Panel>
  );
}

/** The machines agents can run on, with Add machine. */
export function HostsList({ title, othersOnly, without, children, onOpenHost }: Props) {
  const { list: hosts, error, refresh } = useHosts();
  const [open, setOpen] = useState<MachineOpen>();
  const close = () => {
    setOpen(undefined);
    refresh();
  };

  return (
    <>
      <Panel
        title={title ?? "Other machines"}
        action={<NewButton label="Add machine" onClick={() => setOpen({ edit: "new" })} />}
      >
        {error ? (
          <ErrorState message={error} onRetry={refresh} />
        ) : !hosts ? (
          <LoadingState />
        ) : (
          hosts
            .filter((h) => !(othersOnly && isMeatspaceHost(h.name)) && !without?.includes(h.name))
            .map((h) => (
              <HostRow key={h.name} host={h} onOpen={() => (onOpenHost ? onOpenHost(h.name) : setOpen({ edit: h }))} />
            ))
        )}
        {children}
      </Panel>
      {open && (
        <MachineDialogs
          open={open}
          onOpen={setOpen}
          onClose={close}
          {...(onOpenHost && { onAdded: (h: HostInfo) => onOpenHost(h.name) })}
        />
      )}
    </>
  );
}
