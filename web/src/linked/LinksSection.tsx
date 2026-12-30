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
import { useLinked, useLinkRequests } from "./linked";
import { RequestDialog } from "./RequestDialog";

function LinkRow({ link, onOpen }: { link: LinkInfo; onOpen: () => void }) {
  const asked = link.ask && { waiting: "waiting for approval there", gone: "not approved", failed: undefined };
  const said = !link.on
    ? "off"
    : link.ask && asked?.[link.ask.state]
      ? asked[link.ask.state]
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
  const requests = useLinkRequests();
  const [answering, setAnswering] = useState<string>();
  const request = requests.value?.find((r) => r.id === answering);
  const opened = (link: LinkInfo) => void refresh().then(() => setOpen(link.id));
  const shown = links?.find((l) => l.id === open);
  const close = () => {
    setOpen(undefined);
    void refresh();
  };
  if (!links) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  return (
    <>
      <Panel>
        {requests.value?.map((r) => (
          <Row key={r.id} icons={<StatusMark tone="unknown" label="Asking" />} onOpen={() => setAnswering(r.id)}>
            {r.name}
            <span className="ms-row-detail"> · wants to link</span>
          </Row>
        ))}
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
            opened(link);
          }}
          onClose={() => setAdding(false)}
        />
      )}
      {request && (
        <RequestDialog
          request={request}
          onApproved={(link) => {
            setAnswering(undefined);
            void requests.refresh();
            // Straight on to what it gets.
            opened(link);
          }}
          onClose={() => {
            setAnswering(undefined);
            void requests.refresh();
          }}
        />
      )}
      {shown && <LinkDialog link={shown} data={spaces} onChanged={() => void refresh()} onClose={close} />}
    </>
  );
}
