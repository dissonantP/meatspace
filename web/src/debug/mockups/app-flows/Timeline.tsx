import { type ReactNode, useState } from "react";
import {
  Ask,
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
  Tree,
} from "./parts";
import type { FeedEntry, FeedKind, World } from "./world";

type Open = { key: string; kind: "chat" | "doc" | "task"; ref: string };

const kinds: Record<FeedKind, { label: string; icon: IconName }> = {
  turn: { label: "Turn", icon: "chat" },
  report: { label: "Report", icon: "summary" },
  doc: { label: "Doc", icon: "doc" },
  task: { label: "Run", icon: "task" },
  question: { label: "Asks you", icon: "ask" },
};

/**
 * B. Item timeline: an item is one feed of what happened under it (agent turns, reports, doc edits, task runs),
 * its branch summary on top. Anything in the feed opens in place (on a phone, as its own screen).
 */
export function Timeline({ w, narrow }: { w: World; narrow: boolean }) {
  /** The open item; "" is the root, where the feed is the briefing across everything. */
  const [item, setItem] = useState("");
  const [open, setOpen] = useState<Open>();
  const [tree, setTree] = useState(false);

  const pick = (id: string) => {
    setItem(id);
    setOpen(undefined);
    setTree(false);
  };
  const toggle = (o: Open) => setOpen(open?.key === o.key ? undefined : o);
  const under = w.subtree(item);
  const entries = w.feed.filter((e) => under.includes(e.item)).reverse();

  const body = (o: Open) =>
    o.kind === "chat" ? (
      <Chat key={o.ref} w={w} agent={o.ref} compact={!narrow} />
    ) : o.kind === "doc" ? (
      <DocEditor key={o.ref} w={w} id={o.ref} />
    ) : (
      <TaskEditor key={o.ref} w={w} id={o.ref} />
    );

  const entryOpen = (e: FeedEntry): Open | undefined =>
    !e.ref
      ? undefined
      : { key: e.id, kind: e.kind === "doc" ? "doc" : e.kind === "task" ? "task" : "chat", ref: e.ref };

  const entry = (e: FeedEntry, extra?: ReactNode, answered = false) => {
    const o = entryOpen(e);
    const isOpen = open?.key === e.id;
    return (
      <li key={e.id} data-kind={e.kind} data-open={isOpen || undefined} data-answered={answered || undefined}>
        <time>{e.at}</time>
        <span className="af-dot">
          <Icon name={kinds[e.kind].icon} />
        </span>
        <div className="af-entry-body">
          <button type="button" className="af-entry" onClick={() => o && toggle(o)}>
            <span className="af-kind">{answered ? "Asked" : kinds[e.kind].label}</span>
            {e.item !== item && <span className="af-where">{w.item(e.item)?.name}</span>}
            <span className="af-entry-text">{e.text}</span>
            <Icon name={isOpen ? "down" : "chevron"} />
          </button>
          {extra}
          {!narrow && isOpen && o && <div className="af-expand">{body(o)}</div>}
        </div>
      </li>
    );
  };

  const pinned = (
    <div className="af-pinned">
      {w.docsOf(item).map((d) => (
        <button
          key={d.id}
          type="button"
          aria-pressed={open?.key === `doc-${d.id}`}
          onClick={() => toggle({ key: `doc-${d.id}`, kind: "doc", ref: d.id })}
        >
          <Icon name="doc" /> {d.title}
        </button>
      ))}
      {w.tasksOf(item).map((t) => (
        <button
          key={t.id}
          type="button"
          aria-pressed={open?.key === `task-${t.id}`}
          onClick={() => toggle({ key: `task-${t.id}`, kind: "task", ref: t.id })}
        >
          <Icon name="task" /> {t.name}
        </button>
      ))}
      <StartAgent w={w} item={item} started={(id) => setOpen({ key: `new-${id}`, kind: "chat", ref: id })} />
    </div>
  );

  const root = (
    <section className="af-pane af-main af-timeline">
      <RootBriefing w={w} open={pick} />
    </section>
  );

  const feed = !item ? (
    root
  ) : (
    <section className="af-pane af-main af-timeline">
      <ItemHeader w={w} id={item} pick={pick} />
      <div className="af-hero">
        <Head title="Branch summary" />
        <Summary w={w} id={item} open={pick} />
      </div>
      {pinned}
      {!narrow && open && !entries.some((e) => e.id === open.key) && (
        <div className="af-expand af-expand-top">{body(open)}</div>
      )}
      <Head title="Today" count={entries.length} />
      <ol className="af-feed">
        {entries.map((e) => {
          const a = e.kind === "question" && e.ref ? w.agent(e.ref) : undefined;
          const index = a?.msgs.findIndex((m) => m.question) ?? -1;
          const answered = !!a?.msgs[index]?.question?.answer;
          return entry(e, a && index >= 0 && <Ask w={w} agent={a.id} index={index} />, answered);
        })}
      </ol>
    </section>
  );

  if (narrow) {
    const asks = w.asks().length;
    return (
      <div className="af-frame af-phone">
        <header className="af-topbar">
          <button
            type="button"
            aria-label={open ? "Back" : "Items"}
            onClick={() => (open ? setOpen(undefined) : setTree(!tree))}
          >
            <Icon name={open ? "back" : tree ? "close" : "menu"} />
          </button>
          <strong>{tree ? "Items" : (w.item(item)?.name ?? "Since you last looked")}</strong>
          {asks > 0 && <span className="af-ask">{asks}</span>}
        </header>
        <div className="af-screen">
          {tree ? (
            <aside className="af-pane af-side">
              <Tree w={w} selected={item} pick={pick} home={{ current: !item, pick: () => pick("") }} />
            </aside>
          ) : open ? (
            <section className="af-pane af-main">{body(open)}</section>
          ) : (
            feed
          )}
        </div>
      </div>
    );
  }
  return (
    <div className="af-frame af-two">
      <aside className="af-pane af-side">
        <Head title="Items" />
        <Tree w={w} selected={item} pick={pick} home={{ current: !item, pick: () => pick("") }} />
      </aside>
      {feed}
    </div>
  );
}
