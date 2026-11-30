import { type ReactNode, useState } from "react";
import {
  AgentRow,
  AskList,
  Avatar,
  Badges,
  Chat,
  Crumbs,
  DocEditor,
  Head,
  Icon,
  RootBriefing,
  StartAgent,
  State,
  Summary,
  TaskEditor,
  TaskLine,
  Tree,
} from "./parts";
import { type Card, roles, roots, type World } from "./world";

type Side = { kind: "item" } | { kind: "doc" | "task"; id: string };
const suggestions = ["What's happening?", "Start a builder", "Show the tasks", "Open the docs"];

/**
 * C. Chat first: an item opens as a chat with its manager. You mostly act by talking (it answers with cards
 * you can open); the item's docs, children, agents and tasks sit in a side panel.
 */
export function ChatFirst({ w, narrow }: { w: World; narrow: boolean }) {
  /** The open item; "" is home, where Meatspace itself briefs you on everything. */
  const [item, setItem] = useState("");
  /** The agent the main chat is with; none means the item's manager. */
  const [other, setOther] = useState<string>();
  const [side, setSide] = useState<Side>({ kind: "item" });
  const [screen, setScreen] = useState<"chat" | "tree" | "side">("chat");
  const manager = w.managerOf(item);
  const agent = other ?? manager;

  const pick = (id: string) => {
    setItem(id);
    setOther(undefined);
    setSide({ kind: "item" });
    setScreen("chat");
  };
  const showSide = (s: Side) => {
    setSide(s);
    if (narrow) setScreen("side");
  };

  /** What the manager does with what you say: a few things it understands, else a plain reply. */
  const talk = (text: string) => {
    if (!manager) return;
    const t = text.toLowerCase();
    const role = roles.find((r) => t.includes(r));
    if (t.includes("start") && role) {
      const id = w.start(item, role);
      return w.send(manager, text, {
        text: `Started a ${role} on ${w.item(item)?.name}.`,
        card: { kind: "agent", ref: id },
      });
    }
    if (t.includes("happen") || t.includes("summary"))
      return w.send(manager, text, { text: "Here's what's been going on.", card: { kind: "summary", ref: item } });
    const task = w.tasksOf(item)[0];
    if (t.includes("task") || t.includes("schedule"))
      return task
        ? w.send(manager, text, { text: "This one runs on a schedule:", card: { kind: "task", ref: task.id } })
        : w.send(manager, text, { text: `Nothing is scheduled on ${w.item(item)?.name}.` });
    const doc = w.docsOf(item)[0];
    if (t.includes("doc") && doc)
      return w.send(manager, text, { text: "Here it is:", card: { kind: "doc", ref: doc.id } });
    w.send(manager, text);
  };

  const card = (c: Card) => {
    const button = (label: ReactNode, go: () => void) => (
      <button type="button" className="af-card af-card-link" onClick={go}>
        {label} <Icon name="chevron" />
      </button>
    );
    if (c.kind === "summary")
      return (
        <div className="af-card">
          <Head title={`Branch summary · ${w.item(c.ref)?.name}`} />
          <Summary w={w} id={c.ref} open={pick} />
        </div>
      );
    if (c.kind === "agent") {
      const a = w.agent(c.ref);
      return a && <AgentRow agent={a} open={() => setOther(c.ref)} />;
    }
    if (c.kind === "doc")
      return button(
        <>
          <Icon name="doc" /> {w.doc(c.ref)?.title}
        </>,
        () => showSide({ kind: "doc", id: c.ref }),
      );
    const task = w.task(c.ref);
    return task && button(<TaskLine task={task} />, () => showSide({ kind: "task", id: c.ref }));
  };

  const asks = w.asks(item);
  const home = (
    <section className="af-pane af-main af-chatmain">
      <div className="af-convhead">
        <h3>Home</h3>
        <div className="af-muted">Pick a branch to talk to its manager.</div>
      </div>
      <div className="af-home-body">
        <RootBriefing
          w={w}
          open={pick}
          talk={(i, agent) => {
            pick(i);
            setOther(agent === w.managerOf(i) ? undefined : agent);
          }}
        />
      </div>
    </section>
  );
  const chat = !item ? (
    home
  ) : (
    <section className="af-pane af-main af-chatmain">
      <div className="af-convhead">
        <Crumbs w={w} id={item} pick={pick} />
        <h3>{w.item(item)?.name}</h3>
        {manager && !other && (
          <div className="af-with">
            {(() => {
              const m = w.agent(manager);
              return (
                m && (
                  <>
                    <Avatar agent={m} />
                    <strong>{m.role}</strong>
                    <span className="af-muted">
                      manages {w.item(m.item)?.name}
                      {m.item !== item && `, which ${w.item(item)?.name} is under`}
                    </span>
                    <State state={m.state} />
                  </>
                )
              );
            })()}
          </div>
        )}
        {other && manager && (
          <button type="button" className="af-back" onClick={() => setOther(undefined)}>
            <Icon name="back" /> Back to {w.agent(manager)?.role}
          </button>
        )}
      </div>
      {!other && asks.length > 0 && (
        <div className="af-relay">
          <Head title={`Relayed by ${w.agent(manager ?? "")?.role}`} count={asks.length} />
          <AskList w={w} under={item} />
        </div>
      )}
      {agent ? (
        <Chat
          key={agent}
          w={w}
          agent={agent}
          card={card}
          send={other ? undefined : talk}
          top={(say) =>
            !other && (
              <div className="af-suggest">
                {suggestions.map((s) => (
                  <button key={s} type="button" className="af-chip" onClick={() => say(s)}>
                    {s}
                  </button>
                ))}
              </div>
            )
          }
        />
      ) : (
        <div className="af-empty-block">
          <p>Nobody manages {w.item(item)?.name} yet.</p>
          <StartAgent w={w} item={item} started={setOther} />
        </div>
      )}
    </section>
  );

  const panel = !item ? (
    <aside className="af-pane af-sidepanel">
      <Head title="Branches" count={roots.length} />
      <ul className="af-rows">
        {roots.map((r) => (
          <li key={r.id}>
            <button type="button" onClick={() => pick(r.id)}>
              <Icon name="item" /> <span>{r.name}</span> <Badges w={w} id={r.id} />
            </button>
          </li>
        ))}
      </ul>
    </aside>
  ) : (
    <aside className="af-pane af-sidepanel">
      {side.kind !== "item" && (
        <button type="button" className="af-back" onClick={() => setSide({ kind: "item" })}>
          <Icon name="back" /> {w.item(item)?.name}
        </button>
      )}
      {side.kind === "doc" && <DocEditor key={side.id} w={w} id={side.id} />}
      {side.kind === "task" && <TaskEditor key={side.id} w={w} id={side.id} />}
      {side.kind === "item" && (
        <>
          <Head title="Agents" count={w.agentsOf(item).length} />
          <div className="af-agents">
            {w.agentsOf(item).map((a) => (
              <AgentRow
                key={a.id}
                agent={a}
                current={a.id === agent}
                open={() => {
                  setOther(a.id === manager ? undefined : a.id);
                  setScreen("chat");
                }}
              />
            ))}
          </div>
          <Head title="Children" count={w.children(item).length} />
          <ul className="af-rows">
            {w.children(item).map((c) => (
              <li key={c.id}>
                <button type="button" onClick={() => pick(c.id)}>
                  <Icon name="item" /> <span>{c.name}</span>
                </button>
              </li>
            ))}
          </ul>
          <Head title="Docs" count={w.docsOf(item).length} />
          <ul className="af-rows">
            {w.docsOf(item).map((d) => (
              <li key={d.id}>
                <button type="button" onClick={() => showSide({ kind: "doc", id: d.id })}>
                  <Icon name="doc" /> <span>{d.title}</span> <time>{d.editedAt}</time>
                </button>
              </li>
            ))}
          </ul>
          <Head title="Tasks" count={w.tasksOf(item).length} />
          <ul className="af-rows">
            {w.tasksOf(item).map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => showSide({ kind: "task", id: t.id })}>
                  <TaskLine task={t} />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  );

  const tree = (
    <aside className="af-pane af-side">
      <Head title="Items" />
      <Tree w={w} selected={item} pick={pick} home={{ current: !item, pick: () => pick("") }} />
    </aside>
  );

  if (narrow)
    return (
      <div className="af-frame af-phone">
        <header className="af-topbar">
          <button type="button" aria-label="Items" onClick={() => setScreen(screen === "tree" ? "chat" : "tree")}>
            <Icon name={screen === "tree" ? "close" : "menu"} />
          </button>
          <strong>{screen === "tree" ? "Items" : (w.item(item)?.name ?? "Home")}</strong>
          {w.asks().length > 0 && <span className="af-ask">{w.asks().length}</span>}
          <button type="button" onClick={() => setScreen(screen === "side" ? "chat" : "side")}>
            <Icon name={screen === "side" ? "chat" : "item"} /> {screen === "side" ? "Chat" : "Details"}
          </button>
        </header>
        <div className="af-screen">{screen === "tree" ? tree : screen === "side" ? panel : chat}</div>
      </div>
    );
  return (
    <div className="af-frame af-three af-chatfirst" data-wide={side.kind !== "item" || undefined}>
      {tree}
      {chat}
      {panel}
    </div>
  );
}
