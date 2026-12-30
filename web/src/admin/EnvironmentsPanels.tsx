import type { Environment, EnvironmentList } from "@meatspace/shared";
import { useState } from "react";
import { deleteEnvironment, useEnvironments } from "../environments";
import { Link } from "../Link";
import { EnvironmentProgress, stepText } from "../spaces/EnvironmentStatus";
import { ConfirmDelete, DeleteButton } from "../ui/ConfirmDelete";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { KindDialog } from "./KindDialog";
import { Panel } from "./Panel";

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
      >
        {error && <ErrorState message={error} onRetry={() => void refresh()} />}
        {value?.kinds.map((k) => (
          <Row key={k.name} icons={<Icon name="layers" />} title={k.name} onOpen={() => setOpen({ kind: k })}>
            {k.name}
          </Row>
        ))}
        <Row icons={<Icon name="plus" />} muted onOpen={() => setOpen({ kind: "new" })}>
          Add kind
        </Row>
      </Panel>
      {value && value.environments.length > 0 && (
        <Panel title="Ephemeral environments">
          <div className="ms-whole-rows">
            {value.environments.map((e) => (
              <Row
                key={e.name}
                icons={<Icon name="server" />}
                title={e.name}
                onOpen={() => setOpen({ environment: e.name })}
              >
                {e.name}
                <span className={e.state === "failed" ? "ms-row-error" : undefined}>
                  {" "}
                  · {stepText(e)} · {spacesOf(e)}
                </span>
              </Row>
            ))}
          </div>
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
