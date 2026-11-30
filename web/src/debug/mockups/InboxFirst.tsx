import { useState } from "react";
import { agentById, allNodes, findNode, type InboxEntry, inbox, type MockNode } from "./fakeData";
import { Drill } from "./ItemView";

const kindNames: Record<InboxEntry["kind"], string> = {
  question: "Question",
  permission: "Permission",
  finished: "Finished",
  report: "Report",
  stale: "Stale",
};

/** Concept 2: the site opens on a feed of what needs you. You act inline or jump in; browsing is a search away. */
export function InboxFirst() {
  /** What you did with each entry, by id. */
  const [handled, setHandled] = useState<Record<string, string>>({});
  const [query, setQuery] = useState("");
  const [item, setItem] = useState<MockNode>();

  const matches = query.trim()
    ? allNodes().filter((n) => n.name.toLowerCase().includes(query.trim().toLowerCase()))
    : [];
  const pending = inbox.filter((e) => !handled[e.id]);
  const done = inbox.filter((e) => handled[e.id]);
  const handle = (e: InboxEntry, what: string) => setHandled((old) => ({ ...old, [e.id]: what }));

  const entry = (e: InboxEntry) => {
    const node = findNode(e.item);
    const agent = e.agent && agentById(e.agent);
    return (
      <li key={e.id} data-kind={e.kind}>
        <div className="mock-entry-head">
          <span className="mock-kind">{kindNames[e.kind]}</span>
          <button type="button" className="mock-link" onClick={() => node && setItem(node)}>
            {node?.name}
          </button>
          {agent && <span className="mock-muted">· {agent.role}</span>}
          <span className="mock-muted mock-when">{e.when}</span>
        </div>
        <div>{e.text}</div>
        {handled[e.id] ? (
          <div className="mock-muted">{handled[e.id]}</div>
        ) : (
          <div className="mock-actions">
            {e.options?.map((o) => (
              <button key={o} type="button" onClick={() => handle(e, `Answered: ${o}`)}>
                {o}
              </button>
            ))}
            <button type="button" onClick={() => handle(e, "Dismissed")}>
              Dismiss
            </button>
          </div>
        )}
      </li>
    );
  };

  return (
    <Drill
      split
      hint="Open an entry's item to see it here."
      item={item}
      open={setItem}
      close={() => setItem(undefined)}
      landing={
        <>
          <input
            type="search"
            className="mock-search"
            placeholder="Search items…"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {matches.length > 0 && (
            <ul className="mock-list">
              {matches.map((n) => (
                <li key={n.id}>
                  <button type="button" className="mock-link" onClick={() => setItem(n)}>
                    {n.name}
                  </button>
                </li>
              ))}
            </ul>
          )}
          <h4>Needs you ({pending.length})</h4>
          {pending.length ? (
            <ul className="mock-feed">{pending.map(entry)}</ul>
          ) : (
            <p className="mock-muted">Inbox zero.</p>
          )}
          {done.length > 0 && (
            <>
              <h4>Handled</h4>
              <ul className="mock-feed mock-handled">{done.map(entry)}</ul>
            </>
          )}
        </>
      }
    />
  );
}
