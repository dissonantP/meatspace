import type { LinkInfo } from "@meatspace/shared";
import { useState } from "react";
import { ListRow } from "../admin/ListRow";
import { ToCopy } from "../admin/MachineStatus";
import { NewButton, Panel } from "../admin/Panel";
import { sentence } from "../admin/sentence";
import { useTaking } from "../admin/taking";
import { useLinkedItem } from "../admin/useLinkedItem";
import { Link } from "../Link";
import { navigate } from "../route";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { Status, type StatusKind } from "../ui/Status";
import { AddLinkDialog } from "./AddLinkDialog";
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

/** A link's own page. */
const openPage = (name: string) => navigate({ view: "admin", section: "links", item: name });

/** The commands that stop the client here from accepting another Meatspace's settings, which would get in the way. */
function ClientHere() {
  const taking = useTaking(10_000).value;
  const client = taking?.client;
  if (!client || !taking.links.some((l) => l.items.length || l.lends || l.account || l.error)) return null;
  const commands = [client.sharing && "shared-instructions off", client.accounts && "claude-accounts off"].flatMap(
    (c) => (c ? [`meatspace-client ${c}`] : []),
  );
  return (
    <div className="ms-link-state">
      <ErrorState message="The client here still accepts another Meatspace's settings" />
      <ToCopy label="Run on this machine" text={commands.join(" && ")} />
    </div>
  );
}

/** Admin › Links: the Meatspaces this one is linked to, and adding one. */
export function LinksSection({ item }: { item?: string | undefined }) {
  const { value: links, error, refresh } = useLinked();
  const [adding, setAdding] = useState(false);
  const requests = useLinkRequests();
  const [answering, setAnswering] = useState<string>();
  const request = requests.value?.find((r) => r.id === answering);
  useLinkedItem(item, requests.value?.find((r) => r.id === item)?.id, setAnswering);
  if (!links) return error ? <ErrorState message={error} onRetry={refresh} /> : <LoadingState />;
  return (
    <>
      <ClientHere />
      <Panel
        title="Your links"
        action={<NewButton label="Add link" onClick={() => setAdding(true)} />}
        about={
          <>
            Only want agents on another computer? Add it as a machine under{" "}
            <Link to={{ view: "admin", section: "hosts" }}>Ephemeral environments</Link> › Other machines.
          </>
        }
      >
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
          <LinkRow key={link.id} link={link} onOpen={() => openPage(link.name)} />
        ))}
      </Panel>
      {adding && (
        <AddLinkDialog
          onAdded={(link) => {
            setAdding(false);
            openPage(link.name);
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
            openPage(link.name);
          }}
          onClose={() => {
            setAnswering(undefined);
            void requests.refresh();
          }}
        />
      )}
    </>
  );
}
