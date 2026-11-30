/** Pieces every App-flow proposal arranges differently: the item tree, a chat, a doc, a task, a summary. */
import { type ReactNode, useState } from "react";
import { type Agent, type Card, type FeedEntry, roles, roots, type Task, type World } from "./world";

/** A small line-icon set, drawn on a 12px grid so they stay crisp at the dense row height. */
const paths = {
  item: "M1.5 3.5h3l1 1h5v5.5h-9z",
  leaf: "M2.5 1.5h5l2 2v7h-7z",
  doc: "M2.5 1.5h5l2 2v7h-7zM4 6h4M4 8h4",
  chat: "M1.5 2.5h9v6h-5l-2.5 2v-2h-1.5z",
  task: "M6 1.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 1 0 0-9zM6 3.5v2.5l1.75 1.25",
  term: "M1.5 2.5h9v7h-9zM3.5 5l1.5 1-1.5 1M6 7.5h2.5",
  ask: "M4.25 4.5a1.75 1.75 0 1 1 2.5 1.6c-.5.3-.75.6-.75 1.15M6 9v.01",
  summary: "M2 3h8M2 6h8M2 9h5",
  play: "M3.5 2.5v7l6-3.5z",
  plus: "M6 2.5v7M2.5 6h7",
  chevron: "M4.5 3l3 3-3 3",
  down: "M3 4.5l3 3 3-3",
  menu: "M2 3h8M2 6h8M2 9h8",
  close: "M3 3l6 6M9 3l-6 6",
  back: "M7.5 3l-3 3 3 3",
  tabs: "M1.5 3.5h7v7h-7zM3.5 1.5h7v7",
  split: "M1.5 2h9v8h-9zM6 2v8",
  send: "M1.5 6h8M6.5 3l3 3-3 3",
};
export type IconName = keyof typeof paths;
export function Icon({ name }: { name: IconName }) {
  return (
    <svg className="af-icon" viewBox="0 0 12 12" aria-hidden="true">
      <path d={paths[name]} />
    </svg>
  );
}

/** A role's mark: two letters in a block, lit while it runs and filled while it waits on you. */
export function Avatar({ agent }: { agent: Agent }) {
  return (
    <span className="af-avatar" data-state={agent.state} title={agent.role}>
      {agent.role.slice(0, 2)}
    </span>
  );
}

export function State({ state }: { state: Agent["state"] }) {
  return (
    <span className="af-state" data-state={state}>
      {state === "waiting" ? "needs you" : state}
    </span>
  );
}

/** A section heading: small caps label, a count, and an optional action on the right. */
export function Head({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return (
    <div className="af-head">
      <span>{title}</span>
      {count !== undefined && <span className="af-count">{count}</span>}
      {children && <span className="af-head-act">{children}</span>}
    </div>
  );
}

/** An agent in a list: its mark, role, state and latest line. */
export function AgentRow({ agent, open, current }: { agent: Agent; open: () => void; current?: boolean }) {
  const last = agent.msgs.at(-1);
  return (
    <button type="button" className="af-agent" aria-current={current || undefined} onClick={open}>
      <Avatar agent={agent} />
      <span className="af-agent-main">
        <span className="af-agent-top">
          <strong>{agent.role}</strong> <State state={agent.state} />
          <time>{last?.at}</time>
        </span>
        <span className="af-agent-last">{last?.question?.prompt ?? last?.text}</span>
      </span>
    </button>
  );
}

/** Badges for an item: questions waiting under it, and running agents on it. */
export function Badges({ w, id }: { w: World; id: string }) {
  const asks = w.asks(id).length;
  const running = w.agentsOf(id).some((a) => a.state === "running");
  return (
    <span className="af-badges">
      {running && <span className="af-run" title="running" />}
      {asks > 0 && <span className="af-ask">{asks}</span>}
    </span>
  );
}

export const indent = (depth: number) => ({ paddingLeft: `calc(${depth} * var(--af-indent))` });

/** The sidebar hierarchy of items. `extra` lets a proposal hang more rows (docs, chats) under an item. */
export function Tree({
  w,
  selected,
  pick,
  extra,
  home,
}: {
  w: World;
  selected?: string;
  pick: (id: string) => void;
  extra?: (id: string, depth: number) => ReactNode[];
  /** A row above the items for the root briefing. */
  home?: { current: boolean; pick: () => void };
}) {
  const [closed, setClosed] = useState(() => new Set<string>(["todos", "t026"]));
  const toggle = (id: string) =>
    setClosed((old) => {
      const next = new Set(old);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const level = (parent: string | undefined, depth: number): ReactNode =>
    (parent ? w.children(parent) : roots).map((i) => {
      const open = !closed.has(i.id);
      const kids = w.children(i.id).length > 0;
      const more = extra?.(i.id, depth + 1) ?? [];
      const hasMore = kids || more.length > 0;
      return (
        <li key={i.id}>
          <div className="af-row" aria-current={selected === i.id || undefined} style={indent(depth)}>
            <button
              type="button"
              className="af-toggle"
              onClick={() => toggle(i.id)}
              disabled={!hasMore}
              aria-label={open ? "Collapse" : "Expand"}
            >
              {hasMore && <Icon name={open ? "down" : "chevron"} />}
            </button>
            <button type="button" className="af-name" onClick={() => pick(i.id)}>
              <Icon name={kids ? "item" : "leaf"} /> {i.name}
            </button>
            <Badges w={w} id={i.id} />
          </div>
          {open && hasMore && (
            <ul>
              {more}
              {level(i.id, depth + 1)}
            </ul>
          )}
        </li>
      );
    });
  return (
    <ul className="af-tree">
      {home && (
        <li>
          <div className="af-row af-home" aria-current={home.current || undefined}>
            <span className="af-toggle" />
            <button type="button" className="af-name" onClick={home.pick}>
              <Icon name="summary" /> Since you last looked
            </button>
            {w.asks().length > 0 && <span className="af-ask">{w.asks().length}</span>}
          </div>
        </li>
      )}
      {level(undefined, 0)}
    </ul>
  );
}

export function Crumbs({ w, id, pick }: { w: World; id: string; pick: (id: string) => void }) {
  return (
    <nav className="af-crumbs">
      {w
        .path(id)
        .slice(0, -1)
        .map((i) => (
          <span key={i.id}>
            <button type="button" onClick={() => pick(i.id)}>
              {i.name}
            </button>
            <span className="af-sep">/</span>
          </span>
        ))}
    </nav>
  );
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** An item's title block: where it sits, its name, and what it carries. */
export function ItemHeader({
  w,
  id,
  pick,
  children,
}: {
  w: World;
  id: string;
  pick: (id: string) => void;
  children?: ReactNode;
}) {
  const agents = w.agentsOf(id);
  const running = agents.filter((a) => a.state !== "idle").length;
  return (
    <header className="af-itemhead">
      <Crumbs w={w} id={id} pick={pick} />
      <div className="af-itemhead-row">
        <h3>{w.item(id)?.name}</h3>
        {children}
      </div>
      <div className="af-meta">
        <span>
          {count(agents.length, "agent")}
          {running ? ` · ${running} active` : ""}
        </span>
        <span>{count(w.docsOf(id).length, "doc")}</span>
        <span>{count(w.tasksOf(id).length, "task")}</span>
        <span>{count(w.children(id).length, "child", "children")}</span>
      </div>
    </header>
  );
}

/** A question card: the agent's question and its options, or the answer you gave. */
export function Ask({ w, agent, index }: { w: World; agent: string; index: number }) {
  const q = w.agent(agent)?.msgs[index]?.question;
  if (!q) return null;
  return (
    <div className="af-question" data-answered={q.answer ? "" : undefined}>
      <div className="af-question-label">
        <Icon name="ask" /> {q.answer ? "Answered" : "Question for you"}
      </div>
      <div className="af-question-text">{q.prompt}</div>
      {q.answer ? (
        <div className="af-muted">You chose “{q.answer}”</div>
      ) : (
        <div className="af-actions">
          {q.options.map((o, i) => (
            <button
              key={o}
              type="button"
              className={i === 0 ? "af-primary" : undefined}
              onClick={() => w.answer(agent, index, o)}
            >
              {o}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** Every question waiting on you, each with where it came from. */
export function AskList({ w, under, go }: { w: World; under?: string; go?: (item: string, agent: string) => void }) {
  const asks = w.asks(under);
  if (!asks.length) return <p className="af-empty">Nothing needs you.</p>;
  return (
    <ul className="af-asks">
      {asks.map((a) => (
        <li key={`${a.agent.id}-${a.index}`}>
          <div className="af-from">
            <Avatar agent={a.agent} />
            <strong>{a.agent.role}</strong>
            <span className="af-muted">on</span>
            {go ? (
              <button type="button" className="af-link" onClick={() => go(a.agent.item, a.agent.id)}>
                {w.item(a.agent.item)?.name}
              </button>
            ) : (
              w.item(a.agent.item)?.name
            )}
            <time>{a.agent.msgs[a.index]?.at}</time>
          </div>
          <Ask w={w} agent={a.agent.id} index={a.index} />
        </li>
      ))}
    </ul>
  );
}

export function Chat({
  w,
  agent,
  compact = false,
  card,
  send,
  top,
}: {
  w: World;
  agent: string;
  compact?: boolean;
  /** Draws a message's card. */
  card?: (c: Card) => ReactNode;
  /** Replaces the plain send, e.g. so a manager can act on what you say. */
  send?: (text: string) => void;
  /** Shown above the composer, e.g. suggestions. */
  top?: (say: (text: string) => void) => ReactNode;
}) {
  const a = w.agent(agent);
  const [text, setText] = useState("");
  if (!a) return null;
  const say = send ?? ((t: string) => w.send(a.id, t));
  return (
    <div className="af-chat" data-compact={compact || undefined}>
      <div className="af-chat-head">
        <Avatar agent={a} />
        <strong>{a.role}</strong>
        <span className="af-muted">{w.item(a.item)?.name}</span>
        <State state={a.state} />
      </div>
      <ol className="af-msgs">
        {a.msgs.map((m, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: messages are append-only
          <li key={i} data-from={m.from}>
            <div className="af-msg-head">
              <strong>{m.from === "you" ? "you" : a.role}</strong>
              <time>{m.at}</time>
            </div>
            <div>{m.text}</div>
            {m.question && <Ask w={w} agent={a.id} index={i} />}
            {m.card && card?.(m.card)}
          </li>
        ))}
        {a.state === "running" && (
          <li className="af-working">
            <span className="af-run" /> {a.role} is working
          </li>
        )}
      </ol>
      {top?.(say)}
      <form
        className="af-compose"
        onSubmit={(e) => {
          e.preventDefault();
          if (!text.trim()) return;
          say(text.trim());
          setText("");
        }}
      >
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Message ${a.role}…`} />
        <button type="submit" className="af-primary" aria-label="Send" disabled={!text.trim()}>
          <Icon name="send" />
        </button>
      </form>
    </div>
  );
}

/** Pick a role and start it on the item. */
export function StartAgent({ w, item, started }: { w: World; item: string; started: (agent: string) => void }) {
  const [role, setRole] = useState("builder");
  return (
    <form
      className="af-start"
      onSubmit={(e) => {
        e.preventDefault();
        started(w.start(item, role));
      }}
    >
      <select value={role} onChange={(e) => setRole(e.target.value)} aria-label="Role">
        {roles.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
      <button type="submit">
        <Icon name="play" /> Start
      </button>
    </form>
  );
}

export function DocEditor({ w, id }: { w: World; id: string }) {
  const doc = w.doc(id);
  const [body, setBody] = useState(doc?.body ?? "");
  if (!doc) return null;
  const busy = w.agentsOf(doc.item).filter((a) => a.state !== "idle");
  const dirty = body !== doc.body;
  return (
    <div className="af-doc">
      <div className="af-bar">
        <Icon name="doc" />
        <strong>{doc.title}</strong>
        <span className="af-muted">{dirty ? "unsaved" : `saved ${doc.editedAt}`}</span>
        <button type="button" className="af-primary" disabled={!dirty} onClick={() => w.saveDoc(id, body)}>
          Save
        </button>
      </div>
      {busy.length > 0 && (
        <div className="af-live">
          {busy.map((a) => (
            <span key={a.id}>
              <Avatar agent={a} /> {a.role} {a.state === "waiting" ? "is waiting on you" : "is working"} on{" "}
              {w.item(a.item)?.name}
            </span>
          ))}
        </div>
      )}
      <textarea value={body} onChange={(e) => setBody(e.target.value)} aria-label={doc.title} spellCheck={false} />
    </div>
  );
}

const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
/** Plain words for the simple cron shapes the mockup uses; anything else shows as is. */
export function describeCron(cron: string) {
  const [m, h, dom, mon, dow] = cron.trim().split(/\s+/);
  if (!m || !h || dom !== "*" || mon !== "*" || !/^\d+$/.test(m) || !/^\d+$/.test(h)) return cron;
  const at = `${h.padStart(2, "0")}:${m.padStart(2, "0")}`;
  if (dow === "*") return `Every day at ${at}`;
  const day = days[Number(dow)];
  return day ? `Every ${day} at ${at}` : cron;
}

export function TaskEditor({ w, id }: { w: World; id: string }) {
  const task = w.task(id);
  const [t, setT] = useState<Task | undefined>(task);
  if (!task || !t) return null;
  const set = (patch: Partial<Task>) => setT({ ...t, ...patch });
  const dirty = JSON.stringify(t) !== JSON.stringify(task);
  return (
    <form
      className="af-task"
      onSubmit={(e) => {
        e.preventDefault();
        w.saveTask(t);
      }}
    >
      <div className="af-bar">
        <Icon name="task" />
        <strong>{task.name}</strong>
        <span className="af-muted">{dirty ? "unsaved" : `last ran ${task.lastRun}`}</span>
        <button type="submit" className="af-primary" disabled={!dirty}>
          Save
        </button>
      </div>
      <div className="af-fields">
        <label htmlFor={`${id}-on`}>Enabled</label>
        <span>
          <input
            id={`${id}-on`}
            type="checkbox"
            checked={t.enabled}
            onChange={(e) => set({ enabled: e.target.checked })}
          />
        </span>
        <label htmlFor={`${id}-cron`}>Schedule</label>
        <span className="af-cron">
          <input id={`${id}-cron`} value={t.schedule} onChange={(e) => set({ schedule: e.target.value })} />
          <span className="af-muted">{describeCron(t.schedule)}</span>
        </span>
        <label htmlFor={`${id}-role`}>Runs as</label>
        <select id={`${id}-role`} value={t.role} onChange={(e) => set({ role: e.target.value })}>
          {roles.map((r) => (
            <option key={r}>{r}</option>
          ))}
        </select>
        <label htmlFor={`${id}-prompt`}>Prompt</label>
        <textarea id={`${id}-prompt`} value={t.prompt} onChange={(e) => set({ prompt: e.target.value })} />
      </div>
    </form>
  );
}

/** One line per scheduled task, for lists. */
export function TaskLine({ task }: { task: Task }) {
  return (
    <span className="af-taskline" data-off={!task.enabled || undefined}>
      <Icon name="task" />
      <span>{task.name}</span>
      <span className="af-muted">{task.enabled ? describeCron(task.schedule) : "off"}</span>
    </span>
  );
}

/** An item's branch summary, with links into the children it calls out. */
export function Summary({ w, id, open }: { w: World; id: string; open: (child: string) => void }) {
  const s = w.summaries[id];
  if (!s) return <p className="af-empty">No activity under here yet.</p>;
  return (
    <div className="af-summary">
      <p>{s.text}</p>
      {s.children.length > 0 && (
        <ul>
          {s.children.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => {
                  w.mark(2);
                  open(c.id);
                }}
              >
                <span className="af-summary-name">
                  {w.item(c.id)?.name} <Badges w={w} id={c.id} />
                </span>
                <span className="af-muted">{c.line}</span>
                <Icon name="chevron" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A branch's updates, one row per changed item (newest first), so a busy branch stays a few lines long. */
function byItem(entries: FeedEntry[]) {
  const rows = new Map<string, { item: string; latest: FeedEntry; at: number; n: number }>();
  entries.forEach((e, at) => {
    rows.set(e.item, { item: e.item, latest: e, at, n: (rows.get(e.item)?.n ?? 0) + 1 });
  });
  return [...rows.values()].sort((a, b) => b.at - a.at);
}

/** Names of quiet items, collapsed to a count until opened. */
function Quiet({
  label,
  many,
  names,
  open,
}: {
  label: string;
  many: string;
  names: { id: string; name: string }[];
  open: (id: string) => void;
}) {
  const [shown, setShown] = useState(false);
  if (!names.length) return null;
  return (
    <div className="af-quiet">
      <button type="button" className="af-quiet-toggle" aria-expanded={shown} onClick={() => setShown(!shown)}>
        <Icon name={shown ? "down" : "chevron"} /> {count(names.length, label, many)}
      </button>
      {shown &&
        names.map((n) => (
          <button key={n.id} type="button" className="af-chip" onClick={() => open(n.id)}>
            {n.name}
          </button>
        ))}
    </div>
  );
}

/**
 * The root briefing: since you last looked, across the whole tree. What needs you comes first, then each
 * branch where something happened, with its quiet children folded away, then the quiet branches.
 */
export function RootBriefing({
  w,
  open,
  talk,
}: {
  w: World;
  open: (item: string) => void;
  /** Opens an agent's chat, e.g. from a question. */
  talk?: (item: string, agent: string) => void;
}) {
  const b = w.briefing();
  const asks = w.asks();
  const updates = b.active.reduce((n, x) => n + x.entries.length, 0);
  return (
    <div className="af-brief">
      <header className="af-brief-head">
        <div>
          <h3>Since you last looked</h3>
          <div className="af-meta">
            <span>{b.since ? `since ${b.since}` : "from the start"}</span>
            <span>{count(updates, "update")}</span>
            <span>{count(b.active.length, "active branch", "active branches")}</span>
          </div>
        </div>
        <button type="button" onClick={w.markSeen} disabled={!updates}>
          Mark all seen
        </button>
      </header>
      {asks.length > 0 && (
        <section className="af-brief-asks">
          <Head title="Needs you" count={asks.length} />
          <AskList w={w} go={talk} />
        </section>
      )}
      {b.active.map(({ root, entries, quiet }) => (
        <section key={root.id} className="af-brief-branch">
          <header>
            <Icon name="item" />
            <button type="button" className="af-link" onClick={() => open(root.id)}>
              {root.name}
            </button>
            <Badges w={w} id={root.id} />
            <span className="af-count">{count(entries.length, "update")}</span>
          </header>
          {w.summaries[root.id] && <p>{w.summaries[root.id]?.text}</p>}
          <ul className="af-rows af-changed">
            {byItem(entries).map(({ item, latest, n }) => (
              <li key={item}>
                <button type="button" onClick={() => open(item)}>
                  <span className="af-changed-name">
                    {w.item(item)?.name} <Badges w={w} id={item} />
                  </span>
                  <span className="af-changed-line">{latest.text}</span>
                  <span className="af-count">{n > 1 ? `+${n - 1}` : ""}</span>
                  <time>{latest.at}</time>
                </button>
              </li>
            ))}
          </ul>
          <Quiet label="quiet item" many="quiet items" names={quiet} open={open} />
        </section>
      ))}
      {!b.active.length && <p className="af-caught">All caught up. Nothing new{b.since ? ` since ${b.since}` : ""}.</p>}
      <Quiet label="quiet branch" many="quiet branches" names={b.quiet} open={open} />
    </div>
  );
}
