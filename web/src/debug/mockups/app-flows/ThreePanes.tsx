import { useState } from "react";
import {
  AgentRow,
  Chat,
  DocEditor,
  Head,
  Icon,
  ItemHeader,
  RootBriefing,
  StartAgent,
  Summary,
  TaskEditor,
  TaskLine,
  Tree,
} from "./parts";
import type { World } from "./world";

type Middle = { kind: "item" } | { kind: "doc"; id: string } | { kind: "task"; id: string } | { kind: "brief" };
type Screen = "tree" | "item" | "chat";

/** A. Three panes, like an IDE: the tree, the item (or one of its docs or tasks), and a chat that stays beside it. */
export function ThreePanes({ w, narrow }: { w: World; narrow: boolean }) {
  const [item, setItem] = useState("meatspace");
  const [middle, setMiddle] = useState<Middle>({ kind: "brief" });
  const [chat, setChat] = useState<string | undefined>("ms-lead");
  const [screen, setScreen] = useState<Screen>("item");

  const pick = (id: string) => {
    setItem(id);
    setMiddle({ kind: "item" });
    setScreen("item");
  };
  const talk = (agent: string) => {
    setChat(agent);
    setScreen("chat");
  };
  const asks = w.asks().length;
  const chatAgent = chat ? w.agent(chat) : undefined;

  const sidebar = (
    <aside className="af-pane af-side">
      <button
        type="button"
        className="af-needs"
        data-on={asks > 0 || undefined}
        aria-current={middle.kind === "brief" || undefined}
        onClick={() => {
          setMiddle({ kind: "brief" });
          setScreen("item");
        }}
      >
        <Icon name="summary" /> Since you last looked {asks > 0 && <span className="af-ask">{asks}</span>}
      </button>
      <Head title="Items" />
      <Tree w={w} selected={middle.kind === "brief" ? undefined : item} pick={pick} />
    </aside>
  );

  const main = (
    <section className="af-pane af-main">
      {middle.kind === "brief" ? (
        <RootBriefing
          w={w}
          open={pick}
          talk={(i, agent) => {
            pick(i);
            talk(agent);
          }}
        />
      ) : middle.kind === "item" ? (
        <>
          <ItemHeader w={w} id={item} pick={pick} />
          <Head title="Branch summary" />
          <Summary w={w} id={item} open={pick} />
          <Head title="Agents" count={w.agentsOf(item).length}>
            <StartAgent w={w} item={item} started={talk} />
          </Head>
          <div className="af-agents">
            {w.agentsOf(item).map((a) => (
              <AgentRow key={a.id} agent={a} current={chat === a.id} open={() => talk(a.id)} />
            ))}
          </div>
          <div className="af-cols">
            <div>
              <Head title="Docs" count={w.docsOf(item).length} />
              <ul className="af-rows">
                {w.docsOf(item).map((d) => (
                  <li key={d.id}>
                    <button type="button" onClick={() => setMiddle({ kind: "doc", id: d.id })}>
                      <Icon name="doc" /> <span>{d.title}</span> <time>{d.editedAt}</time>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <Head title="Tasks" count={w.tasksOf(item).length} />
              <ul className="af-rows">
                {w.tasksOf(item).map((t) => (
                  <li key={t.id}>
                    <button type="button" onClick={() => setMiddle({ kind: "task", id: t.id })}>
                      <TaskLine task={t} />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </>
      ) : (
        <>
          <button type="button" className="af-back" onClick={() => setMiddle({ kind: "item" })}>
            <Icon name="back" /> {w.item(item)?.name}
          </button>
          {middle.kind === "doc" ? (
            <DocEditor key={middle.id} w={w} id={middle.id} />
          ) : (
            <TaskEditor key={middle.id} w={w} id={middle.id} />
          )}
        </>
      )}
    </section>
  );

  const chatPane = (
    <section className="af-pane af-chatpane">
      {chat ? <Chat key={chat} w={w} agent={chat} /> : <p className="af-empty">Pick an agent.</p>}
    </section>
  );

  if (narrow) {
    const tab = (s: Screen, icon: "menu" | "item" | "chat" | "summary", label: string, badge?: number) => (
      <button type="button" aria-pressed={screen === s} onClick={() => setScreen(s)}>
        <Icon name={icon} />
        <span>{label}</span>
        {badge ? <span className="af-ask">{badge}</span> : null}
      </button>
    );
    return (
      <div className="af-frame af-phone">
        <div className="af-screen">{screen === "tree" ? sidebar : screen === "item" ? main : chatPane}</div>
        <nav className="af-bottombar">
          {tab("tree", "menu", "Items", asks)}
          {tab(
            "item",
            middle.kind === "brief" ? "summary" : "item",
            middle.kind === "brief" ? "Briefing" : (w.item(item)?.name ?? "Item"),
          )}
          {tab("chat", "chat", chatAgent?.role ?? "Chat")}
        </nav>
      </div>
    );
  }
  return (
    <div className="af-frame af-three">
      {sidebar}
      {main}
      {chatPane}
    </div>
  );
}
