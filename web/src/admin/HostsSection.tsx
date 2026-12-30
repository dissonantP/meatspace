import type { HostInfo } from "@meatspace/shared";
import { type ReactNode, useState } from "react";
import { useEnvironments } from "../environments";
import { isMeatspaceHost } from "../meatspaceHost";
import { useMachineNeeds } from "../overview/overview";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { Status } from "../ui/Status";
import { AgentsAcrossSwitch } from "./AgentsAcrossSwitch";
import { EnvironmentsPanels } from "./EnvironmentsPanels";
import { machineStatus } from "./HostStatus";
import { useHosts } from "./hosts";
import { ListRow } from "./ListRow";
import { MachineDialogs, type MachineOpen } from "./MachineDialogs";
import { useMachines } from "./machines";
import { NewButton, Panel } from "./Panel";
import { sentence } from "./sentence";
import { useLinkedItem } from "./useLinkedItem";

type Props = {
  /** A heading, for where it isn't the page's other machines. */
  title?: string;
  /** Leaves out Meatspace's own machine. */
  othersOnly?: boolean;
  /** Machines listed elsewhere: the ephemeral environments. */
  without?: readonly string[];
  /** Goes under the list, in its panel. */
  children?: ReactNode;
  /** A machine to open, as the address names it. */
  linked?: string | undefined;
};

/** Admin › Ephemeral environments: they and their types, then the other machines, apart, and the main one. */
export function HostsSection({ item }: { item?: string | undefined }) {
  const environments = useEnvironments().value?.environments;
  // The machine the address names, unless it's an environment that isn't made, which its own panel opens. The list
  // that shows its row opens it, so what's changed there shows.
  const linked = environments && !environments.some((e) => e.name === item && e.state !== "ready") ? item : undefined;
  return (
    <>
      <EnvironmentsPanels item={item} />
      <HostsList
        othersOnly
        without={environments?.map((e) => e.name) ?? []}
        linked={linked !== undefined && isMeatspaceHost(linked) ? undefined : linked}
      >
        <AgentsAcrossSwitch />
      </HostsList>
      <MainMachine linked={linked !== undefined && isMeatspaceHost(linked) ? linked : undefined} />
    </>
  );
}

function HostRow({ host, onOpen }: { host: HostInfo; onOpen: () => void }) {
  const { needs, short } = useMachineNeeds(host.name);
  const machine = useMachines().value?.machines.find((m) => m.name === host.name);
  const status = machineStatus(host, needs, machine && !!machine.lastSeen);
  const said = host.error?.endsWith("client isn't connected") ? undefined : host.error;
  // "stopped" is also the status: the line says what did.
  const error = said === "stopped" ? "The command that starts its agent ended" : said;
  return (
    <ListRow
      title={host.name}
      onOpen={onOpen}
      name={host.name}
      detail={error ?? (short && sentence(short))}
      detailClass={error && "ms-row-error"}
      status={<Status {...status} />}
    />
  );
}

/** The machine Meatspace runs on, which isn't one of the others. */
function MainMachine({ linked }: { linked?: string | undefined }) {
  const { list, refresh } = useHosts();
  const [open, setOpen] = useState<MachineOpen>();
  const main = list?.find((h) => isMeatspaceHost(h.name));
  useLinkedItem(linked, linked === undefined ? undefined : main, (edit) => setOpen({ edit }));
  if (!main) return null;
  return (
    <Panel title="Main machine" about="The one Meatspace runs on.">
      <HostRow host={main} onOpen={() => setOpen({ edit: main })} />
      {open && (
        <MachineDialogs
          open={open}
          onOpen={setOpen}
          onClose={() => {
            setOpen(undefined);
            refresh();
          }}
        />
      )}
    </Panel>
  );
}

/** The machines agents can run on, with Add machine. */
export function HostsList({ title, othersOnly, without, children, linked }: Props) {
  const { list: hosts, error, refresh } = useHosts();
  const [open, setOpen] = useState<MachineOpen>();
  useLinkedItem(
    linked,
    hosts?.find((h) => h.name === linked),
    (edit) => setOpen({ edit }),
  );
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
            .map((h) => <HostRow key={h.name} host={h} onOpen={() => setOpen({ edit: h })} />)
        )}
        {children}
      </Panel>
      {open && <MachineDialogs open={open} onOpen={setOpen} onClose={close} />}
    </>
  );
}
