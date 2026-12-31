import type { Environment, HostInfo } from "@meatspace/shared";
import { useState } from "react";
import { deleteEnvironment, useEnvironments } from "../environments";
import { Link } from "../Link";
import { isMeatspaceHost } from "../meatspaceHost";
import { navigate } from "../route";
import { EnvironmentProgress } from "../spaces/EnvironmentStatus";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { CopiedTo } from "./CopiedTo";
import { HostDialog } from "./HostDialog";
import { useHosts } from "./hosts";
import { MachineDialogs } from "./MachineDialogs";
import { useMachines } from "./machines";
import { PageHead } from "./PageHead";
import { Panel } from "./Panel";

const toList = () => navigate({ view: "admin", section: "hosts" }, { replace: true });

/** Admin › Ephemeral environments › one machine, an environment or not: what it has of yours, and its settings. */
export function MachinePage({ item: name, part }: { item: string; part?: string | undefined }) {
  const hosts = useHosts();
  const environments = useEnvironments();
  const machines = useMachines();
  const [removing, setRemoving] = useState<HostInfo>();
  const host = hosts.list?.find((h) => h.name === name);
  const environment = environments.value?.environments.find((e) => e.name === name);
  const loading = !hosts.list || !environments.value || (host?.client && !machines.value);
  const failed = hosts.error ?? environments.error ?? machines.error;
  // Until a client has connected, what it takes to get it there comes first.
  const seen = machines.value?.machines.find((m) => m.name === name)?.lastSeen;
  const copied =
    host &&
    !isMeatspaceHost(name) &&
    (host.client ? (
      <CopiedTo key="copied" name={name} part={part} />
    ) : (
      <Panel key="copied" title={`Copied to ${name}`}>
        <p className="ms-dialog-text">Nothing. Copying needs the Meatspace client (see How it connects).</p>
      </Panel>
    ));
  const settings = host && (
    <HostDialog
      key="settings"
      page
      host={host}
      // An environment goes as a whole, above.
      onDelete={environment ? undefined : setRemoving}
      onClose={() => void hosts.refresh()}
    />
  );
  return (
    <>
      <PageHead title={name} section="hosts" list="Ephemeral environments" />
      {loading ? (
        failed ? (
          <ErrorState message={failed} />
        ) : (
          <LoadingState />
        )
      ) : (
        <>
          {!host && !environment && <EmptyState label={`There's no machine called ${name}.`} />}
          {environment && !isMeatspaceHost(name) && (
            <EnvironmentPanel environment={environment} onChange={() => void environments.refresh()} />
          )}
          {seen ? [copied, settings] : [settings, copied]}
        </>
      )}
      {removing && (
        <MachineDialogs
          open={{ remove: removing }}
          onOpen={() => undefined}
          onClose={() => setRemoving(undefined)}
          onRemoved={toList}
        />
      )}
    </>
  );
}

/** An environment's own: its type, the spaces on it, how making it goes, and deleting it. */
function EnvironmentPanel({ environment: e, onChange }: { environment: Environment; onChange: () => void }) {
  const [removing, setRemoving] = useState(false);
  const free = e.spaces.length === 0;
  return (
    <Panel title="Environment">
      <p className="ms-dialog-text">{e.kind}</p>
      {e.spaces.map((s) => (
        <p key={s.id}>
          <Link to={{ view: "space", space: s.id }}>{s.name}</Link>
        </p>
      ))}
      <EnvironmentProgress environment={e} onChange={onChange} onDelete={free ? () => setRemoving(true) : undefined} />
      {/* Refused while a space is on it, so it's done from the space. */}
      {free && e.state === "ready" && <DeleteButton onClick={() => setRemoving(true)} />}
      {removing && (
        <ConfirmDelete
          name={e.name}
          what="Everything on it is lost."
          onDelete={async () => {
            await deleteEnvironment(e.name);
            toList();
          }}
          onClose={() => setRemoving(false)}
        />
      )}
    </Panel>
  );
}
