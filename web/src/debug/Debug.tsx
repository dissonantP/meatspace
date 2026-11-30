import { useEffect, useState } from "react";
import { Activity } from "./activity/Activity";
import { AgentSessions } from "./agents/AgentSessions";
import { Components } from "./components/Components";
import { Instructions, openInstruction } from "./instructions/Instructions";
import { Mockups } from "./mockups/Mockups";
import { Roles } from "./roles/Roles";
import { Spaces } from "./spaces/Spaces";
import { Subscriptions } from "./subscriptions/Subscriptions";
import { Tasks } from "./tasks/Tasks";
import { openId, Terminals } from "./terminals/Terminals";

const views = {
  agents: "Agents",
  spaces: "Spaces",
  roles: "Roles",
  subscriptions: "Subscriptions",
  instructions: "Instructions",
  tasks: "Tasks",
  activity: "Activity",
  terminals: "Terminals",
  mockups: "Mockups",
  components: "Components",
} as const;
type View = keyof typeof views;
const KEY = "meatspace.debugView";

/** The last view picked, kept per browser. An open terminal or instruction file (in the URL hash) needs its view. */
function initialView(): View {
  if (openId() !== undefined) return "terminals";
  if (openInstruction() !== undefined) return "instructions";
  const saved = localStorage.getItem(KEY);
  return saved && Object.hasOwn(views, saved) ? (saved as View) : "agents";
}

/**
 * Plain views that expose each feature's behaviour, for development. Not the real UI: keep
 * behaviour in the server and its API, not here. Hidden views stay mounted, so they keep their state.
 */
export function Debug() {
  const [view, setView] = useState(initialView);

  function pick(v: View) {
    setView(v);
    localStorage.setItem(KEY, v);
  }

  // Back or Forward (or a link) to an open terminal or instruction file shows it, whichever view was picked.
  useEffect(() => {
    const onHash = () => {
      if (openId() !== undefined) setView("terminals");
      if (openInstruction() !== undefined) setView("instructions");
    };
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  return (
    <main>
      <nav className="tabs subtabs">
        {(Object.keys(views) as View[]).map((v) => (
          <button key={v} type="button" aria-pressed={view === v} onClick={() => pick(v)}>
            {views[v]}
          </button>
        ))}
      </nav>
      <div hidden={view !== "agents"}>
        <AgentSessions />
      </div>
      <div hidden={view !== "spaces"}>
        <Spaces />
      </div>
      <div hidden={view !== "roles"}>
        <Roles />
      </div>
      <div hidden={view !== "subscriptions"}>
        <Subscriptions />
      </div>
      <div hidden={view !== "instructions"}>
        <Instructions />
      </div>
      <div hidden={view !== "tasks"}>
        <Tasks />
      </div>
      <div hidden={view !== "activity"}>
        <Activity />
      </div>
      <div hidden={view !== "terminals"}>
        <Terminals />
      </div>
      <div hidden={view !== "mockups"}>
        <Mockups />
      </div>
      <div hidden={view !== "components"}>
        <Components />
      </div>
    </main>
  );
}
