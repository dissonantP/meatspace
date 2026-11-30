import { useState } from "react";
import { allNodes, carries, groupOf, inbox, type MockNode, running, tree } from "./fakeData";
import { Drill, Markers } from "./ItemView";

const columns = { needs: "Needs me", running: "Running", idle: "Idle or asleep", done: "Done" } as const;
type Column = keyof typeof columns;

/** Which column an item sits in: it needs you if an agent asks something of you, or it is an open to-do. */
function columnOf(n: MockNode): Column {
  if (n.done) return "done";
  if (inbox.some((e) => e.item === n.id && (e.kind === "question" || e.kind === "permission"))) return "needs";
  if (groupOf(n.id)?.id === "todos") return "needs";
  return running(n) ? "running" : "idle";
}

/** Concept 4: the site opens on one board of every item, in columns by state, filtered by grouping. */
export function Board() {
  const [group, setGroup] = useState<string>();
  const [item, setItem] = useState<MockNode>();
  /** Cards are items that carry something; plain groups are filters instead. */
  const cards = allNodes().filter((n) => carries(n) && (!group || groupOf(n.id)?.id === group));

  return (
    <Drill
      item={item}
      open={setItem}
      close={() => setItem(undefined)}
      landing={
        <>
          <nav className="tabs">
            <button type="button" aria-pressed={!group} onClick={() => setGroup(undefined)}>
              All
            </button>
            {tree.map((g) => (
              <button key={g.id} type="button" aria-pressed={group === g.id} onClick={() => setGroup(g.id)}>
                {g.name}
              </button>
            ))}
          </nav>
          <div className="mock-board">
            {(Object.keys(columns) as Column[]).map((c) => {
              const inColumn = cards.filter((n) => columnOf(n) === c);
              return (
                <section key={c} className="mock-column">
                  <h4>
                    {columns[c]} ({inColumn.length})
                  </h4>
                  {inColumn.map((n) => (
                    <button key={n.id} type="button" className="mock-card mock-card-button" onClick={() => setItem(n)}>
                      <strong>{n.name}</strong>
                      <span className="mock-muted">{groupOf(n.id)?.name}</span>
                      <Markers node={n} />
                    </button>
                  ))}
                </section>
              );
            })}
          </div>
        </>
      }
    />
  );
}
