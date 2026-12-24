import { type SpaceInboxEntry, withoutQuietToken } from "@meatspace/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { spaceAgentApi } from "../agentApi";
import { errorText } from "../api";
import { Link } from "../Link";
import type { Route } from "../route";
import type { Space } from "../spaces/spaces";
import { Count } from "../ui/Count";
import { Icon, IconButton } from "../ui/Icon";
import { Row } from "../ui/Row";
import { ErrorState } from "../ui/StatePatterns";
import { senderName, senderSpace } from "./inboxEntries";
import { MessageBox } from "./MessageBox";
import "./queue.css";

export type QueueProps = {
  spaceId: string;
  entries: SpaceInboxEntry[];
  /** For a sender's name and link. */
  spaceOf: (id: string) => Space | undefined;
  routeTo: (id: string) => Route;
  /** Messages you sent that are still on their way to the agent's inbox, last in the queue. */
  sending?: { key: number; text: string; entryId?: string }[];
};

/** What waits for the space's agent: one "Queued" row with the count, which opens to the entries, each of which you can edit, send into the running turn now (steering), or cancel. */
export function Queue({ spaceId, entries, spaceOf, routeTo, sending = [] }: QueueProps) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<string>();
  const [error, setError] = useState<string>();
  // Cancelled before the stream has dropped its row.
  const [cancelled, setCancelled] = useState<string[]>([]);
  // An error is about the entries as they were.
  useEffect(() => {
    void entries;
    setError(undefined);
  }, [entries]);
  const waiting = sending.filter((m) => !m.entryId || !cancelled.includes(m.entryId));
  const failure = entries.find((e) => e.error)?.error;
  const count = entries.length + waiting.length;
  if (!count) return null;
  const agent = spaceAgentApi(spaceId);
  const act = async (what: Promise<unknown>) => {
    setError(undefined);
    await what.catch((e) => setError(errorText(e)));
  };
  const sender = (entry: SpaceInboxEntry) => {
    const from = senderSpace(entry, spaceOf);
    return from ? (
      <Link to={routeTo(from.id)} title={from.name}>
        {from.name}
      </Link>
    ) : (
      senderName(entry, spaceOf)
    );
  };
  return (
    <div className="ms-queue">
      <Row
        icons={<Icon name={open ? "down" : "right"} />}
        onOpen={() => {
          setOpen(!open);
          setError(undefined);
        }}
        expanded={open}
        actions={<Count n={count} />}
      >
        Queued
      </Row>
      {error && <ErrorState message={error} />}
      {failure && <ErrorState message={`Not delivered: ${failure}`} />}
      {open && (
        <div className="ms-queue-entries">
          {entries.map((entry, i) =>
            entry.id === editing ? (
              <EditEntry
                key={entry.id}
                text={entry.text}
                onSave={(text) => act(agent.editQueued(entry.id, text).then(() => setEditing(undefined)))}
                onClose={() => setEditing(undefined)}
              />
            ) : (
              <Entry
                key={entry.id}
                entry={entry}
                sender={sender(entry)}
                first={i === 0}
                last={i === entries.length - 1}
                onMove={(direction) => act(agent.moveQueued(entry.id, direction))}
                onEdit={() => setEditing(entry.id)}
                onSendNow={() => act(agent.sendNow(entry.id))}
                onCancel={() => act(agent.cancelQueued(entry.id))}
              />
            ),
          )}
          {waiting.map((m) => {
            const id = m.entryId;
            // The server has it: edit or cancel it now, without waiting for the stream to list it.
            if (id && id === editing)
              return (
                <EditEntry
                  key={m.key}
                  text={m.text}
                  onSave={(text) => act(agent.editQueued(id, text).then(() => setEditing(undefined)))}
                  onClose={() => setEditing(undefined)}
                />
              );
            return (
              <Row
                key={m.key}
                title={m.text}
                muted={!id}
                icons={
                  id && (
                    <>
                      <IconButton name="edit" label="Edit" className="ghost" onClick={() => setEditing(id)} />
                      <IconButton
                        name="send"
                        label="Send now"
                        className="ghost"
                        onClick={() => act(agent.sendNow(id).then(() => setCancelled([...cancelled, id])))}
                      />
                      <IconButton
                        name="x"
                        label="Cancel"
                        className="ghost"
                        onClick={() => act(agent.cancelQueued(id).then(() => setCancelled([...cancelled, id])))}
                      />
                    </>
                  )
                }
              >
                <span className="ms-queue-from">You:</span> <span className="ms-queue-text">“{m.text}”</span>
                {!id && (
                  <>
                    {" "}
                    <span className="ms-queue-from">sending…</span>
                  </>
                )}
              </Row>
            );
          })}
        </div>
      )}
    </div>
  );
}

function Entry({
  entry,
  sender,
  first,
  last,
  onMove,
  onEdit,
  onSendNow,
  onCancel,
}: {
  entry: SpaceInboxEntry;
  sender: ReactNode;
  first: boolean;
  last: boolean;
  onMove: (direction: "up" | "down") => void;
  onEdit: () => void;
  onSendNow: () => void;
  onCancel: () => void;
}) {
  // A workflow run now goes by its name: its instructions are long, and not for editing.
  const workflow = entry.kind === "workflow";
  return (
    <Row
      title={workflow ? entry.taskName : withoutQuietToken(entry.text)}
      icons={
        <>
          <IconButton name="up" label="Move up" className="ghost" disabled={first} onClick={() => onMove("up")} />
          <IconButton
            name="downarrow"
            label="Move down"
            className="ghost"
            disabled={last}
            onClick={() => onMove("down")}
          />
          {!workflow && <IconButton name="edit" label="Edit" className="ghost" onClick={onEdit} />}
          <IconButton name="send" label="Send now" className="ghost" onClick={onSendNow} />
          <IconButton name="x" label="Cancel" className="ghost" onClick={onCancel} />
        </>
      }
    >
      {workflow ? (
        <span className="ms-queue-text">{entry.taskName}</span>
      ) : (
        <>
          <span className="ms-queue-from">{sender}:</span>{" "}
          <span className="ms-queue-text">“{withoutQuietToken(entry.text)}”</span>
        </>
      )}
    </Row>
  );
}

/** The entry's text in a message box; Enter on a desktop, Ctrl/Cmd-Enter or Save saves it, Esc or Discard leaves it as it was. */
function EditEntry({
  text: was,
  onSave,
  onClose,
}: {
  text: string;
  onSave: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(was);
  const blank = !text.trim();
  const ref = useRef<HTMLDivElement>(null);
  // Its buttons in view, in a queue that scrolls.
  useEffect(() => {
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  return (
    <div ref={ref}>
      <MessageBox
        label="Edit message"
        value={text}
        onChange={setText}
        onSubmit={() => !blank && onSave(text)}
        onEscape={onClose}
        autoFocus
      >
        <IconButton name="x" label="Discard" className="ghost" onClick={onClose} />
        <IconButton name="check" label="Save" className="primary" type="submit" disabled={blank} />
      </MessageBox>
    </div>
  );
}
