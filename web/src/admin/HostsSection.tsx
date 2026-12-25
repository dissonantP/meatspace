import type { HostInfo } from "@meatspace/shared";
import { useState } from "react";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { HostDialog } from "./HostDialog";
import { HostStatus } from "./HostStatus";
import { deleteHost, useHosts } from "./hosts";
import { removeMachine } from "./machines";
import { Panel } from "./Panel";

/** What's open over the list: a host's dialog (or Add host's), or the question before removing one. */
type Open = { edit: HostInfo | "new" } | { remove: HostInfo };

/** What deleting a machine with the client doesn't do. */
const CLIENT_STAYS =
  "Its spaces stay, but go offline (or back to SSH, if it was added that way before). The client stays installed there until you run meatspace-client uninstall.";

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
          {...(open.remove.client && { what: CLIENT_STAYS })}
          onDelete={async () => {
            await (open.remove.client ? removeMachine : deleteHost)(open.remove.name);
            close();
          }}
          onClose={close}
        />
      )}
    </>
  );
}
