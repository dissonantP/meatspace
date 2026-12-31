import type { HostInfo } from "@meatspace/shared";
import { ConfirmDelete } from "../ui/ConfirmDelete";
import { HostDialog } from "./HostDialog";
import { deleteHost } from "./hosts";
import { useMachines } from "./machines";

/** What's open over a list of machines: one's dialog (or Add machine's), or the question before removing one. */
export type MachineOpen = { edit: HostInfo | "new" } | { remove: HostInfo };

type Props = {
  open: MachineOpen;
  onOpen: (open: MachineOpen) => void;
  onClose: () => void;
  /** After it's removed, in place of `onClose`. */
  onRemoved?: () => void;
  /** A machine with the client was added: in place of going on in the dialog. */
  onAdded?: (host: HostInfo) => void;
};

export function MachineDialogs({ open, onOpen, onClose, onRemoved, onAdded }: Props) {
  if ("edit" in open)
    return (
      <HostDialog
        host={open.edit === "new" ? undefined : open.edit}
        onDelete={(h) => onOpen({ remove: h })}
        onClose={onClose}
        onAdded={onAdded}
      />
    );
  const host = open.remove;
  const remove = async () => {
    await deleteHost(host.name);
    (onRemoved ?? onClose)();
  };
  return host.client && host.roots.length > 0 ? (
    <DeleteMachine host={host} onDelete={remove} onClose={onClose} />
  ) : (
    <ConfirmDelete name={host.name} onDelete={remove} onClose={onClose} />
  );
}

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
