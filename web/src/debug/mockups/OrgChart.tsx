import { useState } from "react";
import { allAgents, allNodes, carries, type MockAgent, type MockNode, nodeOfAgent } from "./fakeData";
import { Drill } from "./ItemView";

/** Concept 3: the site opens on the chain of command, you at the top; work items hang off their owners. */
export function OrgChart() {
  const [item, setItem] = useState<MockNode>();
  const agents = allAgents();
  const items = allNodes().filter(carries);
  const unowned = items.filter((n) => !n.owner);

  const card = (a: MockAgent) => {
    const owns = items.filter((n) => n.owner === a.id);
    const reports = agents.filter((r) => r.manager === a.id);
    const home = nodeOfAgent(a.id);
    return (
      <li key={a.id}>
        <div className="mock-card">
          <button type="button" className="mock-link" onClick={() => home && setItem(home)}>
            <strong>{a.role}</strong>
          </button>{" "}
          <span className="mock-state" data-state={a.state}>
            {a.state}
          </span>
          <div className="mock-muted">{a.lastMessage}</div>
          {owns.length > 0 && (
            <div className="mock-owns">
              Owns:{" "}
              {owns.map((n) => (
                <button key={n.id} type="button" className="mock-chip" onClick={() => setItem(n)}>
                  {n.name}
                </button>
              ))}
            </div>
          )}
        </div>
        {reports.length > 0 && <ul>{reports.map(card)}</ul>}
      </li>
    );
  };

  return (
    <Drill
      item={item}
      open={setItem}
      close={() => setItem(undefined)}
      landing={
        <>
          <ul className="mock-org">
            <li>
              <div className="mock-card mock-you">
                <strong>You</strong>
              </div>
              <ul>{agents.filter((a) => !a.manager).map(card)}</ul>
            </li>
          </ul>
          <h4>Nobody owns these ({unowned.length})</h4>
          <div className="mock-owns">
            {unowned.map((n) => (
              <button key={n.id} type="button" className="mock-chip" onClick={() => setItem(n)}>
                {n.name}
              </button>
            ))}
          </div>
        </>
      }
    />
  );
}
