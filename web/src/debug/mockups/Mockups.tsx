import { useState } from "react";
import { AppFlows } from "./app-flows/AppFlows";
import { Board } from "./Board";
import { ChiefOfStaff } from "./ChiefOfStaff";
import { InboxFirst } from "./InboxFirst";
import { OrgChart } from "./OrgChart";
import { TreeIndex } from "./TreeIndex";

/**
 * Clickable mockups of different answers to "what do you land on, and how do you get around?", on one fake
 * world. Add one here; delete them once a design is decided.
 */
const concepts = {
  tree: { name: "Tree index", View: TreeIndex },
  inbox: { name: "Inbox first", View: InboxFirst },
  org: { name: "Org chart", View: OrgChart },
  board: { name: "Board", View: Board },
  chief: { name: "Chief of staff", View: ChiefOfStaff },
};
type Id = keyof typeof concepts;

/** The five navigation concepts (task 011). */
function Concepts() {
  const [id, setId] = useState<Id>("tree");
  const { View } = concepts[id];
  return (
    <>
      <nav className="tabs">
        {(Object.keys(concepts) as Id[]).map((m) => (
          <button key={m} type="button" aria-pressed={id === m} onClick={() => setId(m)}>
            {concepts[m].name}
          </button>
        ))}
      </nav>
      <View />
    </>
  );
}

const sets = {
  flows: { name: "App flows", View: AppFlows },
  concepts: { name: "Navigation concepts", View: Concepts },
};
type SetId = keyof typeof sets;

export function Mockups() {
  const [set, setSet] = useState<SetId>("flows");
  const { View } = sets[set];
  return (
    <section>
      <h2>Mockups</h2>
      <nav className="tabs mock-sets">
        {(Object.keys(sets) as SetId[]).map((s) => (
          <button key={s} type="button" aria-pressed={set === s} onClick={() => setSet(s)}>
            {sets[s].name}
          </button>
        ))}
      </nav>
      <View />
    </section>
  );
}
