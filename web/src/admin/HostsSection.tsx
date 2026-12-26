import type { HostInfo } from "@meatspace/shared";
import { useState } from "react";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { HostDialog } from "./HostDialog";
import { HostStatus } from "./HostStatus";
import { deleteHost, useHosts } from "./hosts";
import { Panel } from "./Panel";

/** What's open over the list: a host's dialog (or Add host's), or the question before removing one. */
type Open = { edit: HostInfo | "new" } | { remove: HostInfo };

/** What deleting a machine that has the client doesn't do. */
const clientStays = (name: string) =>
  `The client stays on ${name}. To remove it too, run ~/.local/bin/meatspace-client uninstall there.`;

/** Admin › Hosts: this machine, then the other hosts agents can run on, with Add host. */
export function HostsSection() {
  const { list: hosts, error, refresh } = useHosts();
  const [open, setOpen] = useState<Open>();
  const close = () => {
    setOpen(undefined);
    refresh();
  };

  return (
    <>
      <Panel>
        {error ? (
          <ErrorState message={error} onRetry={refresh} />
        ) : !hosts ? (
          <LoadingState />
        ) : (
          hosts.map((h) => (
            <Row key={h.name} icons={<HostStatus host={h} />} title={h.name} onOpen={() => setOpen({ edit: h })}>
              {h.name}
              {h.error && <span className="ms-row-error"> · {h.error}</span>}
            </Row>
          ))
        )}
        <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen({ edit: "new" })}>
          Add host
        </Row>
      </Panel>
      {open && "edit" in open && (
        <HostDialog
          host={open.edit === "new" ? undefined : open.edit}
          onDelete={(h) => setOpen({ remove: h })}
          onClose={close}
        />
      )}
      {open && "remove" in open && (
        <ConfirmDelete
          name={open.remove.name}
          {...(open.remove.client && open.remove.roots.length > 0 && { what: clientStays(open.remove.name) })}
          onDelete={async () => {
            await deleteHost(open.remove.name);
            close();
          }}
          onClose={close}
        />
      )}
    </>
  );
}
