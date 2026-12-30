import type { LinkInfo } from "@meatspace/shared";
import { useState } from "react";
import { ListRow } from "../admin/ListRow";
import { NewButton, Panel } from "../admin/Panel";
import { sentence } from "../admin/sentence";
import { useLinkedItem } from "../admin/useLinkedItem";
import type { Spaces } from "../spaces/spaces";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { Status, type StatusKind } from "../ui/Status";
import { AddLinkDialog } from "./AddLinkDialog";
import { LinkDialog } from "./LinkDialog";
import { useLinked, useLinkRequests } from "./linked";
import { RequestDialog } from "./RequestDialog";

function linkStatus(link: LinkInfo): { kind: StatusKind; word: string } {
  if (!link.on) return { kind: "off", word: "Off" };
  if (link.changed || (link.joined && link.error)) return { kind: "bad", word: "Failed" };
  if (link.reachable) return { kind: "ok", word: "Connected" };
  return { kind: "off", word: link.joined ? "Offline" : "Not connected yet" };
}

function LinkRow({ link, onOpen }: { link: LinkInfo; onOpen: () => void }) {
  const asked = link.ask && { waiting: "waiting for approval there", gone: "not approved", failed: undefined };
  const said = !link.on
    ? undefined
    : link.ask && asked?.[link.ask.state]
      ? asked[link.ask.state]
      : link.joined || link.changed
        ? link.error
        : undefined;
  return (
    <ListRow
      title={link.name}
      onOpen={onOpen}
      name={link.name}
      detail={said && sentence(said)}
      status={<Status {...linkStatus(link)} />}
    />
  );
}

/** Admin › Links: the Meatspaces this one is linked to, and adding one. */
export function LinksSection({ spaces, item }: { spaces: Spaces; item?: string | undefined }) {
  const { value: links, error, refresh } = useLinked();
  const [open, setOpen] = useState<string>();
  const [adding, setAdding] = useState(false);
  const requests = useLinkRequests();
  const [answering, setAnswering] = useState<string>();
  const request = requests.value?.find((r) => r.id === answering);
  useLinkedItem(item, requests.value?.find((r) => r.id === item)?.id, setAnswering);
  const opened = (link: LinkInfo) => void refresh().then(() => setOpen(link.id));
  const shown = links?.find((l) => l.id === open);
  const close = () => {
    setOpen(undefined);
    void refresh();
  };
  if (!links) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  return (
    <>
      <Panel title="Your links" action={<NewButton label="Add link" onClick={() => setAdding(true)} />}>
        {links.length === 0 && !requests.value?.length && <EmptyState label="No links yet" />}
        {requests.value?.map((r) => (
          <ListRow
            key={r.id}
            onOpen={() => setAnswering(r.id)}
            name={r.name}
            detail="Wants to link"
            status={<Status kind="review" word="Needs your OK" />}
          />
        ))}
        {links.map((link) => (
          <LinkRow key={link.id} link={link} onOpen={() => setOpen(link.id)} />
        ))}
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
