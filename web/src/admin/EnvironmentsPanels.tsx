import type { Environment, EnvironmentList } from "@meatspace/shared";
import { useState } from "react";
import { useEnvironments } from "../environments";
import { useMachineNeeds } from "../overview/overview";
import { navigate } from "../route";
import { stepText } from "../spaces/EnvironmentStatus";
import { EmptyState, ErrorState } from "../ui/StatePatterns";
import { Status } from "../ui/Status";
import { machineStatus } from "./HostStatus";
import { useHosts } from "./hosts";
import { KindDialog } from "./KindDialog";
import { ListRow } from "./ListRow";
import { useMachines } from "./machines";
import { NewButton, Panel } from "./Panel";
import { sentence } from "./sentence";

type Kind = EnvironmentList["kinds"][number];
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
export function EnvironmentsPanels() {
  const { value, error, refresh } = useEnvironments();
  /** The type whose dialog is open. */
  const [open, setOpen] = useState<Kind | "new">();
  const close = () => {
    setOpen(undefined);
    void refresh();
  };
  return (
    <>
      <Panel title="Environments">
        {error && <ErrorState message={error} onRetry={() => void refresh()} />}
        {value?.environments.length === 0 && (
          <EmptyState label="None yet. Pick a type as a new space's machine to make one." />
        )}
        {value?.environments.map((e) => (
          <EnvironmentRow
            key={e.name}
            environment={e}
            onOpen={() => navigate({ view: "admin", section: "hosts", item: e.name })}
          />
        ))}
      </Panel>
      <Panel
        title="Types"
        about="What an environment is made with: your vendor's commands."
        action={<NewButton label="Add type" onClick={() => setOpen("new")} />}
      >
        {value?.kinds.length === 0 && <EmptyState label="No types yet" />}
        {value?.kinds.map((k) => (
          <ListRow key={k.name} title={k.name} onOpen={() => setOpen(k)} name={k.name} />
        ))}
      </Panel>
      {open && <KindDialog kind={open === "new" ? undefined : open} onClose={close} />}
    </>
  );
}
