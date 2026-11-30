import { type ReactNode, useState } from "react";
import { agentById, type MockNode, running } from "./fakeData";

/** Small badges for what a node carries. */
export function Markers({ node }: { node: MockNode }) {
  return (
    <span className="mock-markers">
      {node.doc && <span title="doc">doc</span>}
      {node.agents?.length ? <span title="agents">{node.agents.length} ag</span> : null}
      {node.terminals?.length ? <span title="terminals">{node.terminals.length} term</span> : null}
      {running(node) && (
        <span className="mock-running" title="running">
          ●
        </span>
      )}
    </span>
  );
}

const tabNames = { doc: "Doc", agents: "Agents", terminals: "Terminals" } as const;
type Tab = keyof typeof tabNames;

/** The one item view every mockup opens: the tabs the item carries, then its sub-items. */
export function ItemView({ node, open, back }: { node: MockNode; open: (n: MockNode) => void; back: () => void }) {
  const tabs = (Object.keys(tabNames) as Tab[]).filter((t) => (t === "doc" ? node.doc : node[t]?.length));
  const [tab, setTab] = useState<Tab | undefined>(tabs[0]);
  const owner = node.owner && agentById(node.owner);

  return (
    <section className="mock-node">
      <button type="button" className="mock-back" onClick={back}>
        ‹ Back
      </button>
      <h3>{node.name}</h3>
      <div className="mock-muted">
        {node.path && <code>{node.path}</code>} {owner && <>Owner: {owner.role}</>} {node.done && "Done"}
      </div>
      {tabs.length > 0 && (
        <nav className="tabs">
          {tabs.map((t) => (
            <button key={t} type="button" aria-pressed={tab === t} onClick={() => setTab(t)}>
              {tabNames[t]}
            </button>
          ))}
        </nav>
      )}
      {tab === "doc" && <pre>{node.doc}</pre>}
      {tab === "agents" && (
        <ul className="mock-list">
          {node.agents?.map((a) => (
            <li key={a.id}>
              <strong>{a.role}</strong>{" "}
              <span className="mock-state" data-state={a.state}>
                {a.state}
              </span>
              <span className="mock-muted">reports to {a.manager ? agentById(a.manager)?.role : "you"}</span>
              <div className="mock-muted">{a.lastMessage}</div>
            </li>
          ))}
        </ul>
      )}
      {tab === "terminals" && (
        <ul className="mock-list">
          {node.terminals?.map((t) => (
            <li key={t.name}>
              <strong>{t.name}</strong>{" "}
              <span className="mock-state" data-state={t.running ? "running" : "exited"}>
                {t.running ? "running" : "exited"}
              </span>
              <div className="mock-muted">
                <code>{t.command}</code>
              </div>
            </li>
          ))}
        </ul>
      )}
      {node.children && (
        <>
          <h4>Contents</h4>
          {node.children.length ? (
            <ul className="mock-list">
              {node.children.map((c) => (
                <li key={c.id}>
                  <button type="button" className="mock-link" onClick={() => open(c)}>
                    {c.name}
                  </button>
                  <Markers node={c} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="mock-muted">Empty group.</p>
          )}
        </>
      )}
      {!tabs.length && !node.children && <p className="mock-muted">Nothing here.</p>}
    </section>
  );
}

/**
 * A concept's landing screen plus the item opened from it. `split` puts them side by side on a desktop;
 * otherwise, and always on a phone, the item replaces the landing screen (which stays mounted) until Back.
 */
export function Drill({
  landing,
  item,
  open,
  close,
  split = false,
  hint = "Pick an item.",
}: {
  landing: ReactNode;
  item?: MockNode;
  open: (n: MockNode) => void;
  close: () => void;
  split?: boolean;
  hint?: string;
}) {
  return (
    <div className={split ? "mock-split" : "mock-replace"} data-open={item ? "" : undefined}>
      <div className="mock-landing">{landing}</div>
      {item ? (
        <ItemView key={item.id} node={item} open={open} back={close} />
      ) : (
        split && <p className="mock-node mock-muted">{hint}</p>
      )}
    </div>
  );
}
