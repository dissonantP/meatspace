import type { LinkInfo } from "@meatspace/shared";
import { useState } from "react";
import { Panel } from "../admin/Panel";
import type { Spaces } from "../spaces/spaces";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState, LoadingState } from "../ui/StatePatterns";
import { StatusMark } from "../ui/StatusMark";
import { AddLinkDialog } from "./AddLinkDialog";
import { LinkDialog } from "./LinkDialog";
import { useLinked } from "./linked";

function LinkRow({ link, onOpen }: { link: LinkInfo; onOpen: () => void }) {
  const said = !link.on
    ? "off"
    : link.joined || link.changed
      ? link.error
      : link.reachable
        ? undefined
        : "not connected yet";
  const failed = link.on && link.joined && link.error;
  const tone = link.changed || failed ? "bad" : link.reachable ? "ok" : "unknown";
  return (
    <Row
      icons={<StatusMark tone={tone} label={link.reachable ? "Connected" : "Not connected"} />}
      title={link.name}
      onOpen={onOpen}
    >
      {link.name}
      {said && <span className="ms-row-detail"> · {said}</span>}
    </Row>
  );
}

/** Admin › Links: the Meatspaces this one is linked to, and adding one. */
export function LinksSection({ spaces }: { spaces: Spaces }) {
  const { value: links, error, refresh } = useLinked();
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState(false);
  const shown = links?.find((l) => l.id === open);
  const close = () => {
    setOpen(undefined);
    void refresh();
  };
  if (!links) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  return (
    <>
      <Panel>
        {links.map((link) => (
          <LinkRow key={link.id} link={link} onOpen={() => setOpen(link.id)} />
        ))}
        <Row icons={<Icon name="plus" />} muted onOpen={() => setAdding(true)}>
          Add link
        </Row>
      </Panel>
      {adding && (
        <AddLinkDialog
          onAdded={(link) => {
            setAdding(false);
            void refresh().then(() => setOpen(link.id));
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {shown && <LinkDialog link={shown} data={spaces} onChanged={() => void refresh()} onClose={close} />}
    </>
  );
}
