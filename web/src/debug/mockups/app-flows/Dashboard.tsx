import { type ReactNode, useState } from "react";
import {
  AgentRow,
  AskList,
  Avatar,
  Chat,
  DocEditor,
  Head,
  Icon,
  type IconName,
  ItemHeader,
  RootBriefing,
  StartAgent,
  Summary,
  TaskEditor,
  TaskLine,
  Tree,
} from "./parts";
import { roots, type World } from "./world";

type Full =
  | { kind: "asks" }
  | { kind: "summary" }
  | { kind: "agent"; id: string }
  | { kind: "doc"; id: string }
  | { kind: "task"; id: string };

/**
 * E. Item dashboard: an item opens as a dense panel of blocks (needs you, agents, branch summary, docs, tasks),
 * and each block drills into a full view of one thing.
 */
export function Dashboard({ w, narrow }: { w: World; narrow: boolean }) {
  /** The open item; "" is the root, whose dashboard is the briefing across everything. */
  const [item, setItem] = useState("");
  const [full, setFull] = useState<Full>();
  const [tree, setTree] = useState(false);

  const pick = (id: string) => {
    setItem(id);
    setFull(undefined);
    setTree(false);
  };

  const block = (
    icon: IconName,
    title: string,
    count: number | undefined,
    more: (() => void) | undefined,
    body: ReactNode,
    hot = false,
  ) => (
    <section className="af-block" data-hot={hot || undefined}>
      <header>
        <Icon name={icon} />
        <strong>{title}</strong>
        {count !== undefined && <span className="af-count">{count}</span>}
        {more && (
          <button type="button" className="af-more" onClick={more}>
            Open <Icon name="chevron" />
          </button>
        )}
      </header>
      {body}
    </section>
  );

  const asks = w.asks(item || undefined);
  const agents = w.agentsOf(item);
  const under = item ? w.subtree(item) : roots.flatMap((r) => w.subtree(r.id));
  const active = w.agents.filter((a) => under.includes(a.item) && a.state !== "idle").length;
  const last = w.feed.filter((e) => under.includes(e.item)).at(-1);
  const stat = (n: ReactNode, label: string, hot = false) => (
    <div className="af-stat" data-hot={hot || undefined}>
      <span className="af-stat-n">{n}</span>
      <span className="af-stat-l">{label}</span>
    </div>
  );
  const asksBlock = block(
    "ask",
    "Needs you",
    asks.length,
    asks.length ? () => setFull({ kind: "asks" }) : undefined,
    asks.length ? (
      <ul className="af-rows">
        {asks.map((a) => (
          <li key={`${a.agent.id}-${a.index}`}>
            <button type="button" onClick={() => setFull({ kind: "agent", id: a.agent.id })}>
              <Avatar agent={a.agent} />
              <span className="af-two-line">
                <span className="af-muted">
                  {a.agent.role} · {w.item(a.agent.item)?.name}
                </span>
                <span>{a.question.prompt}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    ) : (
      <p className="af-empty">All clear.</p>
    ),
    asks.length > 0,
  );
  const summaryBlock = block(
    "summary",
    "Branch summary",
    undefined,
    () => setFull({ kind: "summary" }),
    <Summary w={w} id={item} open={pick} />,
  );
  const agentsBlock = block(
    "chat",
    "Agents",
    agents.length,
    undefined,
    <>
      <div className="af-agents">
        {agents.map((a) => (
          <AgentRow key={a.id} agent={a} open={() => setFull({ kind: "agent", id: a.id })} />
        ))}
      </div>
      <StartAgent w={w} item={item} started={(id) => setFull({ kind: "agent", id })} />
    </>,
  );
  const docsBlock = block(
    "doc",
    "Docs",
    w.docsOf(item).length,
    undefined,
    w.docsOf(item).length ? (
      <ul className="af-rows">
        {w.docsOf(item).map((d) => (
          <li key={d.id}>
            <button type="button" onClick={() => setFull({ kind: "doc", id: d.id })}>
              <Icon name="doc" /> <span>{d.title}</span> <time>{d.editedAt}</time>
            </button>
          </li>
        ))}
      </ul>
    ) : (
      <p className="af-empty">No docs.</p>
    ),
  );
  const tasksBlock = block(
    "task",
    "Tasks",
    w.tasksOf(item).length,
    undefined,
    w.tasksOf(item).length ? (
      <ul className="af-rows">
        {w.tasksOf(item).map((t) => (
          <li key={t.id}>
            <button type="button" onClick={() => setFull({ kind: "task", id: t.id })}>
              <TaskLine task={t} />
            </button>
          </li>
        ))}
      </ul>
    ) : (
      <p className="af-empty">Nothing scheduled.</p>
    ),
  );
  const blocks = (
    <>
      <div className="af-stats">
        {stat(asks.length || "–", "needs you", asks.length > 0)}
        {stat(active, item ? "agents active in branch" : "agents active")}
        {stat(item ? under.length - 1 : under.length, item ? "items below" : "items")}
        {stat(last?.at ?? "–", "last activity")}
      </div>
      {!item ? (
        <RootBriefing
          w={w}
          open={pick}
          talk={(i, agent) => {
            setItem(i);
            setFull({ kind: "agent", id: agent });
          }}
        />
      ) : (
        <div className="af-blocks">
          {narrow ? (
            <div>
              {asksBlock}
              {summaryBlock}
              {agentsBlock}
              {docsBlock}
              {tasksBlock}
            </div>
          ) : (
            <>
              <div>
                {asksBlock}
                {agentsBlock}
                {tasksBlock}
              </div>
              <div>
                {summaryBlock}
                {docsBlock}
              </div>
            </>
          )}
        </div>
      )}
    </>
  );

  const fullName =
    full &&
    (full.kind === "asks"
      ? "Needs you"
      : full.kind === "summary"
        ? "Branch summary"
        : full.kind === "agent"
          ? w.agent(full.id)?.role
          : full.kind === "doc"
            ? w.doc(full.id)?.title
            : w.task(full.id)?.name);

  /** A doc's full view keeps its item's agents in sight, so you can edit while they work. */
  const fullView = (f: Full) => {
    if (f.kind === "asks") return <AskList w={w} under={item} go={(_, id) => setFull({ kind: "agent", id })} />;
    if (f.kind === "summary")
      return (
        <>
          <Summary w={w} id={item} open={pick} />
          <Head title="Activity" />
          <ul className="af-log">
            {w.feed
              .filter((e) => under.includes(e.item))
              .reverse()
              .map((e) => (
                <li key={e.id}>
                  <time>{e.at}</time>
                  <span className="af-where">{w.item(e.item)?.name}</span>
                  <span>{e.text}</span>
                </li>
              ))}
          </ul>
        </>
      );
    if (f.kind === "agent") return <Chat key={f.id} w={w} agent={f.id} />;
    if (f.kind === "task") return <TaskEditor key={f.id} w={w} id={f.id} />;
    return (
      <div className="af-docfull">
        <DocEditor key={f.id} w={w} id={f.id} />
        <aside>
          <Head title="Agents here" />
          {w.agentsOf(w.doc(f.id)?.item ?? "").map((a) => (
            <AgentRow key={a.id} agent={a} open={() => setFull({ kind: "agent", id: a.id })} />
          ))}
        </aside>
      </div>
    );
  };

  const main = (
    <section className="af-pane af-main">
      {full && narrow ? null : full ? (
        <header className="af-itemhead">
          <nav className="af-crumbs">
            <button type="button" onClick={() => setFull(undefined)}>
              {w.item(item)?.name}
            </button>
            <span className="af-sep">/</span>
          </nav>
          <div className="af-itemhead-row">{full.kind !== "agent" && <h3>{fullName}</h3>}</div>
        </header>
      ) : item ? (
        <ItemHeader w={w} id={item} pick={pick} />
      ) : null}
      {full ? fullView(full) : blocks}
    </section>
  );

  const side = (
    <aside className="af-pane af-side">
      <Head title="Items" />
      <Tree w={w} selected={item} pick={pick} home={{ current: !item, pick: () => pick("") }} />
    </aside>
  );

  if (narrow)
    return (
      <div className="af-frame af-phone">
        <header className="af-topbar">
          <button
            type="button"
            aria-label={full ? "Back" : "Items"}
            onClick={() => (full ? setFull(undefined) : setTree(!tree))}
          >
            <Icon name={full ? "back" : tree ? "close" : "menu"} />
          </button>
          <strong>{tree ? "Items" : full ? fullName : (w.item(item)?.name ?? "Everything")}</strong>
          {w.asks().length > 0 && <span className="af-ask">{w.asks().length}</span>}
        </header>
        <div className="af-screen">{tree ? side : main}</div>
      </div>
    );
  return (
    <div className="af-frame af-two">
      {side}
      {main}
    </div>
  );
}
