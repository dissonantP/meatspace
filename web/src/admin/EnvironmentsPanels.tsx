import type { Environment, EnvironmentList } from "@meatspace/shared";
import { useState } from "react";
import { deleteEnvironment, useEnvironments } from "../environments";
import { Link } from "../Link";
import { EnvironmentProgress, stepText } from "../spaces/EnvironmentStatus";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { EmptyState, ErrorState } from "../ui/StatePatterns";
import { Status } from "../ui/Status";
import { KindDialog } from "./KindDialog";
import { ListRow } from "./ListRow";
import { NewButton, Panel } from "./Panel";

type Kind = EnvironmentList["kinds"][number];
/** What's open over the lists: a kind's dialog, an environment's, or the question before deleting one. */
type Open = { kind: Kind | "new" } | { environment: string } | { remove: Environment };

const spacesOf = ({ spaces }: Environment) => spaces.map((s) => s.name).join(", ") || "no space";

/** Admin › Hosts: the kinds of ephemeral environment, and the environments there are. */
export function EnvironmentsPanels() {
  const { value, error, refresh } = useEnvironments();
  const [open, setOpen] = useState<Open>();
  const close = () => {
    setOpen(undefined);
    void refresh();
  };
  const shown =
    open && "environment" in open ? value?.environments.find((e) => e.name === open.environment) : undefined;
  return (
    <>
      <Panel
        title="Kinds of ephemeral environment"
        about="Machines made for a space; you can delete one along with its space. Add a kind with your vendor's commands, then pick it as a new space's Host."
        action={<NewButton label="Add kind" onClick={() => setOpen({ kind: "new" })} />}
      >
        {error && <ErrorState message={error} onRetry={() => void refresh()} />}
        {value?.kinds.length === 0 && <EmptyState label="No kinds yet" />}
        {value?.kinds.map((k) => (
          <ListRow key={k.name} title={k.name} onOpen={() => setOpen({ kind: k })} name={k.name} />
        ))}
      </Panel>
      {value && value.environments.length > 0 && (
        <Panel title="Ephemeral environments">
          {value.environments.map((e) => (
            <ListRow
              key={e.name}
              title={e.name}
              onOpen={() => setOpen({ environment: e.name })}
              name={e.name}
              detail={spacesOf(e)}
              status={
                <Status kind={e.state === "failed" ? "bad" : e.state === "ready" ? "ok" : "off"} word={stepText(e)} />
              }
            />
          ))}
        </Panel>
      )}
      {open && "kind" in open && <KindDialog kind={open.kind === "new" ? undefined : open.kind} onClose={close} />}
      {shown && (
        <Dialog
          title={shown.name}
          onClose={close}
          // Refused while a space is on it, so it's done from the space.
          footer={
            shown.spaces.length === 0 &&
            shown.state === "ready" && <DeleteButton onClick={() => setOpen({ remove: shown })} />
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
