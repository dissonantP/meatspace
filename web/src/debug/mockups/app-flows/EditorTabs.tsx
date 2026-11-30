import { type ReactNode, useState } from "react";
import {
  Avatar,
  Chat,
  count,
  DocEditor,
  Head,
  Icon,
  type IconName,
  ItemHeader,
  RootBriefing,
  StartAgent,
  Summary,
  TaskEditor,
  Tree,
} from "./parts";
import type { World } from "./world";

type Tab = { kind: "item" | "doc" | "chat" | "task" | "term" | "brief"; ref: string };
type Group = { id: string; tabs: Tab[]; active?: number };
const same = (a: Tab, b: Tab) => a.kind === b.kind && a.ref === b.ref;
const icon: Record<Tab["kind"], IconName> = {
  item: "item",
  doc: "doc",
  chat: "chat",
  task: "task",
  term: "term",
  brief: "summary",
};

/** Fake terminals, by item: tabs can hold one too. */
const terms: Record<string, string> = { meatspace: "dev server" };

/**
 * D. Editor tabs, like VS Code: an item is a folder in the sidebar whose rows are its docs, chats, tasks and
 * terminals, and anything opens as a tab. Two tab groups let you put a doc beside a chat.
 */
export function EditorTabs({ w, narrow }: { w: World; narrow: boolean }) {
  const [groups, setGroups] = useState<Group[]>([
    // Opens on the briefing, like an editor's welcome tab.
    { id: "left", tabs: [{ kind: "brief", ref: "" }], active: 0 },
  ]);
  const [focus, setFocus] = useState(0);
  const [switcher, setSwitcher] = useState(false);
  /** On a phone: the tree is home, and something open covers it. */
  const [home, setHome] = useState(false);

  const open = (t: Tab) => {
    setGroups((gs) => {
      const g = gs[focus] ?? gs[0];
      if (!g) return gs;
      const at = g.tabs.findIndex((x) => same(x, t));
      const tabs = at >= 0 ? g.tabs : [...g.tabs, t];
      return gs.map((x, i) =>
        i === Math.min(focus, gs.length - 1) ? { ...x, tabs, active: at >= 0 ? at : tabs.length - 1 } : x,
      );
    });
    setHome(false);
    setSwitcher(false);
  };
  const close = (gi: number, ti: number) => {
    const closed = groups.map((g, i) => {
      if (i !== gi) return g;
      const tabs = g.tabs.filter((_, j) => j !== ti);
      const active = g.active ?? 0;
      return { ...g, tabs, active: Math.max(0, Math.min(ti < active ? active - 1 : active, tabs.length - 1)) };
    });
    const next = closed.length > 1 ? closed.filter((g) => g.tabs.length) : closed;
    setGroups(next);
    setFocus((f) => Math.min(f, next.length - 1));
  };
  /** Moves the focused tab into a second group on the right. */
  const split = () => {
    const g = groups[focus];
    const t = g?.tabs[g.active ?? 0];
    if (!t || groups.length > 1 || g.tabs.length < 2) return;
    setGroups([
      { id: "left", tabs: g.tabs.filter((x) => !same(x, t)), active: 0 },
      { id: "right", tabs: [t], active: 0 },
    ]);
    setFocus(1);
  };

  const label = (t: Tab) =>
    t.kind === "item"
      ? w.item(t.ref)?.name
      : t.kind === "doc"
        ? w.doc(t.ref)?.title
        : t.kind === "chat"
          ? w.agent(t.ref)?.role
          : t.kind === "task"
            ? w.task(t.ref)?.name
            : t.kind === "term"
              ? terms[t.ref]
              : "Since you last looked";

  const view = (t: Tab) => {
    if (t.kind === "doc") return <DocEditor key={t.ref} w={w} id={t.ref} />;
    if (t.kind === "chat") return <Chat key={t.ref} w={w} agent={t.ref} />;
    if (t.kind === "task") return <TaskEditor key={t.ref} w={w} id={t.ref} />;
    if (t.kind === "term")
      return (
        <pre className="af-term">
          <span className="af-muted">~/Desktop/Projects/meatstick</span>
          {
            "\n$ npm run dev\n\n  VITE v8.3.8  ready in 412 ms\n\n  ➜  Local:   http://localhost:5173/\n  ➜  press h + enter to show help\n"
          }
          <span className="af-caret" />
        </pre>
      );
    if (t.kind === "brief")
      return (
        <RootBriefing
          w={w}
          open={(id) => open({ kind: "item", ref: id })}
          talk={(_, agent) => open({ kind: "chat", ref: agent })}
        />
      );
    return (
      <div>
        <ItemHeader w={w} id={t.ref} pick={(id) => open({ kind: "item", ref: id })}>
          <StartAgent w={w} item={t.ref} started={(id) => open({ kind: "chat", ref: id })} />
        </ItemHeader>
        <Head title="Branch summary" />
        <Summary w={w} id={t.ref} open={(id) => open({ kind: "item", ref: id })} />
      </div>
    );
  };

  const extra = (id: string, depth: number) => {
    const row = (t: Tab, text: ReactNode) => (
      <li key={`${t.kind}-${t.ref}`}>
        <button
          type="button"
          className="af-file"
          style={{ paddingLeft: `calc(${depth} * var(--af-indent) + 1rem)` }}
          onClick={() => open(t)}
        >
          <Icon name={icon[t.kind]} /> {text}
        </button>
      </li>
    );
    return [
      ...w.docsOf(id).map((d) => row({ kind: "doc", ref: d.id }, d.title)),
      ...w.agentsOf(id).map((a) =>
        row(
          { kind: "chat", ref: a.id },
          <>
            <span>{a.role}</span> <Avatar agent={a} />
          </>,
        ),
      ),
      ...w.tasksOf(id).map((t) => row({ kind: "task", ref: t.id }, t.name)),
      ...(terms[id] ? [row({ kind: "term", ref: id }, terms[id])] : []),
    ];
  };

  const asks = w.asks().length;
  const tree = (
    <aside className="af-pane af-side">
      <Head title="Explorer" />
      <Tree
        w={w}
        pick={(id) => open({ kind: "item", ref: id })}
        extra={extra}
        home={{ current: false, pick: () => open({ kind: "brief", ref: "" }) }}
      />
    </aside>
  );
  const status = (
    <footer className="af-status">
      <button type="button" data-on={asks > 0 || undefined} onClick={() => open({ kind: "brief", ref: "" })}>
        <Icon name="ask" /> {asks ? `${asks} ${asks === 1 ? "needs" : "need"} you` : "Nothing needs you"}
      </button>
      <span className="af-muted">{w.agents.filter((a) => a.state === "running").length} running</span>
      {!narrow && (
        <button type="button" onClick={split} disabled={groups.length > 1 || (groups[0]?.tabs.length ?? 0) < 2}>
          <Icon name="split" /> Split right
        </button>
      )}
    </footer>
  );

  if (narrow) {
    const all = groups.flatMap((g) => g.tabs);
    const g = groups[focus] ?? groups[0];
    const current = g?.tabs[g.active ?? 0];
    return (
      <div className="af-frame af-phone">
        <header className="af-topbar">
          <button type="button" aria-label="Items" onClick={() => setHome(!home)}>
            <Icon name={home ? "back" : "menu"} />
          </button>
          <strong>{home ? "Items" : current && label(current)}</strong>
          <button type="button" aria-label="Open tabs" aria-pressed={switcher} onClick={() => setSwitcher(!switcher)}>
            <Icon name="tabs" /> {count(all.length, "tab")}
          </button>
        </header>
        <div className="af-screen">
          {switcher ? (
            <ul className="af-switcher">
              {groups.map((grp, gi) =>
                grp.tabs.map((t, ti) => (
                  <li key={`${grp.id}-${t.kind}-${t.ref}`}>
                    <button
                      type="button"
                      onClick={() => {
                        setFocus(gi);
                        setGroups((gs) => gs.map((x, i) => (i === gi ? { ...x, active: ti } : x)));
                        setSwitcher(false);
                        setHome(false);
                      }}
                    >
                      <span className="af-switcher-kind">
                        <Icon name={icon[t.kind]} /> {t.kind}
                      </span>
                      <strong>{label(t)}</strong>
                    </button>
                    <button type="button" onClick={() => close(gi, ti)} aria-label="Close">
                      <Icon name="close" />
                    </button>
                  </li>
                )),
              )}
            </ul>
          ) : home || !current ? (
            tree
          ) : (
            <section className="af-pane af-main">{view(current)}</section>
          )}
        </div>
        {status}
      </div>
    );
  }
  return (
    <div className="af-frame af-tabs-layout">
      {tree}
      <div className="af-groups">
        {groups.map((g, gi) => {
          const current = g.tabs[g.active ?? 0];
          return (
            <section
              key={g.id}
              className="af-group"
              data-focus={gi === focus || undefined}
              onPointerDown={() => setFocus(gi)}
            >
              <nav className="af-tabstrip">
                {g.tabs.map((t, ti) => (
                  <span key={`${t.kind}-${t.ref}`} className="af-tab" aria-current={ti === g.active || undefined}>
                    <button
                      type="button"
                      onClick={() => setGroups((gs) => gs.map((x, i) => (i === gi ? { ...x, active: ti } : x)))}
                    >
                      <Icon name={icon[t.kind]} /> {label(t)}
                    </button>
                    <button type="button" onClick={() => close(gi, ti)} aria-label="Close">
                      <Icon name="close" />
                    </button>
                  </span>
                ))}
              </nav>
              <div className="af-pane af-main">
                {current ? view(current) : <p className="af-empty">Open something from the explorer.</p>}
              </div>
            </section>
          );
        })}
      </div>
      {status}
    </div>
  );
}
