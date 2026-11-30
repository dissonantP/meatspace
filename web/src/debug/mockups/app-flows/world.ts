/**
 * The fake world every App-flow proposal shares, and the in-browser store its journeys change. Nothing here
 * talks to the server: each proposal gets its own copy, so clicking through one leaves the others untouched.
 */
import { useMemo, useReducer } from "react";

export type Item = { id: string; name: string; parent?: string; manager?: string };
/** A card is something an agent shows in its message rather than describes: a summary, an agent, a doc, a task. */
export type Card = { kind: "summary" | "agent" | "doc" | "task"; ref: string };
export type Msg = { from: "you" | "agent"; text: string; at: string; question?: Question; card?: Card };
export type Question = { prompt: string; options: string[]; answer?: string };
export type Agent = { id: string; role: string; item: string; state: "running" | "idle" | "waiting"; msgs: Msg[] };
export type Doc = { id: string; item: string; title: string; body: string; editedAt: string };
export type Task = {
  id: string;
  item: string;
  name: string;
  schedule: string;
  role: string;
  prompt: string;
  enabled: boolean;
  lastRun: string;
};
export type FeedKind = "turn" | "report" | "doc" | "task" | "question";
/** `own` marks what you did yourself, which the root briefing leaves out. */
export type FeedEntry = {
  id: string;
  item: string;
  at: string;
  kind: FeedKind;
  text: string;
  ref?: string;
  own?: boolean;
};

export const roles = ["assistant", "builder", "reviewer", "qa", "tutor"];

export const journeys = [
  "Answer a question",
  "Start an agent and chat",
  "Branch summary, then a child",
  "Edit a doc while an agent works",
  "Change a scheduled prompt",
] as const;

const items: Item[] = [
  { id: "repos", name: "Repos", manager: "eng" },
  { id: "meatspace", name: "meatspace", parent: "repos", manager: "ms-lead" },
  { id: "t027", name: "027 App flow mockups", parent: "meatspace" },
  { id: "t026", name: "026 Rolling summaries", parent: "meatspace" },
  { id: "herdr", name: "herdr", parent: "repos" },
  { id: "dotfiles", name: "dotfiles", parent: "repos" },
  { id: "printer-app", name: "printer-app", parent: "repos" },
  { id: "initiatives", name: "Initiatives" },
  { id: "tagalog", name: "Learn Tagalog", parent: "initiatives", manager: "tutor" },
  { id: "fitness", name: "Fitness", parent: "initiatives" },
  { id: "todos", name: "TODOs" },
  { id: "passport", name: "Renew passport", parent: "todos" },
  { id: "printer", name: "Fix the printer jam", parent: "todos" },
];

const agents: Agent[] = [
  {
    id: "eng",
    role: "assistant",
    item: "repos",
    state: "idle",
    msgs: [
      { from: "you", text: "Keep an eye on the repos for me.", at: "09:02" },
      { from: "agent", text: "Will do. I'll brief you when something under Repos needs you.", at: "09:02" },
    ],
  },
  {
    id: "ms-lead",
    role: "assistant",
    item: "meatspace",
    state: "running",
    msgs: [
      { from: "you", text: "Start a builder on 027.", at: "10:14" },
      { from: "agent", text: "Started builder on 027 App flow mockups. 026 merged this morning.", at: "10:15" },
      { from: "you", text: "Write 026's rolling summaries into OVERVIEW.md.", at: "10:20" },
    ],
  },
  {
    id: "b027",
    role: "builder",
    item: "t027",
    state: "waiting",
    msgs: [
      { from: "agent", text: "Read the task and DESIGN.md. Sketching the five proposals.", at: "10:16" },
      {
        from: "agent",
        text: "One call before I go on.",
        at: "10:31",
        question: {
          prompt: "On a phone, should the sidebar be a drawer or its own screen?",
          options: ["Drawer", "Own screen", "Your call"],
        },
      },
    ],
  },
  {
    id: "rev026",
    role: "reviewer",
    item: "t026",
    state: "idle",
    msgs: [{ from: "agent", text: "No blocking findings. Two nits fixed.", at: "08:40" }],
  },
  {
    id: "tutor",
    role: "tutor",
    item: "tagalog",
    state: "idle",
    msgs: [{ from: "agent", text: "Today's lesson: ordering food. Printed.", at: "07:00" }],
  },
];

const docs: Doc[] = [
  {
    id: "ms-overview",
    item: "meatspace",
    title: "OVERVIEW.md",
    body: "# Meatspace\n\nA new agent harness on top of the agent CLIs.\n\n- Run: npm start\n- Check: npm run check",
    editedAt: "yesterday",
  },
  {
    id: "ms-design",
    item: "meatspace",
    title: "DESIGN.md",
    body: "# Design\n\nDark, compact, blocky.",
    editedAt: "Nov 20",
  },
  {
    id: "t027-task",
    item: "t027",
    title: "Task 027",
    body: "# App flow mockups\n\nFive proposals, five journeys, desktop and phone.",
    editedAt: "10:12",
  },
  { id: "tg-plan", item: "tagalog", title: "Plan", body: "Goal: a basic conversation by summer.", editedAt: "Nov 18" },
  {
    id: "pp-steps",
    item: "passport",
    title: "Steps",
    body: "- Photo\n- Form DS-82\n- Mail by December",
    editedAt: "Nov 10",
  },
];

const tasks: Task[] = [
  {
    id: "lesson",
    item: "tagalog",
    name: "Daily lesson",
    schedule: "0 7 * * *",
    role: "tutor",
    prompt: "Make and print today's lesson.",
    enabled: true,
    lastRun: "07:00 today",
  },
  {
    id: "deps",
    item: "meatspace",
    name: "Dependency check",
    schedule: "0 3 * * 1",
    role: "builder",
    prompt: "Check for outdated dependencies and open a task for each.",
    enabled: true,
    lastRun: "Mon 03:00",
  },
];

const feed: FeedEntry[] = [
  { id: "f1", item: "tagalog", at: "07:00", kind: "task", text: "Daily lesson ran: ordering food.", ref: "lesson" },
  { id: "f2", item: "t026", at: "08:40", kind: "report", text: "reviewer: no blocking findings.", ref: "rev026" },
  { id: "f3", item: "t026", at: "09:10", kind: "report", text: "026 Rolling summaries merged.", ref: "rev026" },
  { id: "f4", item: "t027", at: "10:12", kind: "doc", text: "Task 027 edited.", ref: "t027-task" },
  {
    id: "f5",
    item: "meatspace",
    at: "10:15",
    kind: "turn",
    text: "assistant started a builder on 027.",
    ref: "ms-lead",
  },
  { id: "f6", item: "t027", at: "10:16", kind: "turn", text: "builder: sketching the five proposals.", ref: "b027" },
  { id: "f7", item: "t027", at: "10:31", kind: "question", text: "builder asks: sidebar on a phone?", ref: "b027" },
];

/** A branch summary per item, as the summarizer would write it, with the children it calls out. */
export const summaries: Record<string, { text: string; children: { id: string; line: string }[] }> = {
  repos: {
    text: "Busy morning in meatspace: 026 merged and 027 is being built. herdr is quiet.",
    children: [
      { id: "meatspace", line: "026 merged; builder on 027 is waiting on you." },
      { id: "herdr", line: "No activity this week." },
    ],
  },
  meatspace: {
    text: "Rolling summaries (026) passed review and merged. The 027 builder is blocked on a question.",
    children: [
      { id: "t027", line: "Builder asked about the phone sidebar." },
      { id: "t026", line: "Reviewed and merged at 09:10." },
    ],
  },
  initiatives: {
    text: "Tagalog lessons are on schedule.",
    children: [{ id: "tagalog", line: "Lesson printed at 07:00." }],
  },
  tagalog: { text: "Seven lessons in a row. Next: directions.", children: [] },
  todos: {
    text: "Nothing moved this week.",
    children: [
      { id: "passport", line: "Mail by December." },
      { id: "printer", line: "Untouched." },
    ],
  },
};

type State = {
  agents: Agent[];
  docs: Doc[];
  tasks: Task[];
  feed: FeedEntry[];
  done: boolean[];
  /** Agents started in this session, so journey 2 ticks only once you talk to one. */
  started: string[];
  /** How far into the feed you have looked: the root briefing covers what came after. */
  seen: number;
};

type Action =
  | { type: "answer"; agent: string; index: number; answer: string }
  | { type: "send"; agent: string; text: string }
  | { type: "reply"; agent: string; text: string; card?: Card }
  | { type: "start"; id: string; item: string; role: string }
  | { type: "doc"; id: string; body: string }
  | { type: "task"; task: Task }
  | { type: "mark"; journey: number }
  | { type: "seen" };

const now = () => new Date().toTimeString().slice(0, 5);
let seq = 0;
const nextId = (p: string) => `${p}-${++seq}`;

function tick(done: boolean[], j: number) {
  if (done[j]) return done;
  const next = [...done];
  next[j] = true;
  return next;
}

/** You last looked after the 07:00 lesson, so the briefing starts with the morning's repo work. */
export const initial = (): State => ({
  agents,
  docs,
  tasks,
  feed,
  done: journeys.map(() => false),
  started: [],
  seen: 1,
});

export function reduce(s: State, a: Action): State {
  const mapAgent = (id: string, f: (g: Agent) => Agent) => s.agents.map((g) => (g.id === id ? f(g) : g));
  const log = (e: Omit<FeedEntry, "id" | "at">) => [...s.feed, { ...e, id: nextId("f"), at: now() }];
  switch (a.type) {
    case "answer": {
      const agent = s.agents.find((g) => g.id === a.agent);
      if (!agent) return s;
      return {
        ...s,
        agents: mapAgent(a.agent, (g) => ({
          ...g,
          state: "running",
          msgs: g.msgs.map((m, i) =>
            i === a.index && m.question ? { ...m, question: { ...m.question, answer: a.answer } } : m,
          ),
        })),
        feed: log({
          item: agent.item,
          kind: "turn",
          text: `You answered ${agent.role}: ${a.answer}.`,
          ref: a.agent,
          own: true,
        }),
        done: tick(s.done, 0),
      };
    }
    case "send":
      return {
        ...s,
        agents: mapAgent(a.agent, (g) => ({
          ...g,
          state: "running",
          msgs: [...g.msgs, { from: "you", text: a.text, at: now() }],
        })),
        done: s.started.includes(a.agent) ? tick(s.done, 1) : s.done,
      };
    case "reply": {
      const agent = s.agents.find((g) => g.id === a.agent);
      if (!agent) return s;
      return {
        ...s,
        agents: mapAgent(a.agent, (g) => ({
          ...g,
          // An agent with a question still open goes back to waiting on you.
          state: g.msgs.some((m) => m.question && !m.question.answer) ? "waiting" : "idle",
          msgs: [...g.msgs, { from: "agent", text: a.text, at: now(), card: a.card }],
        })),
        feed: log({ item: agent.item, kind: "turn", text: `${agent.role}: ${a.text}`, ref: a.agent }),
      };
    }
    case "start":
      return {
        ...s,
        agents: [
          ...s.agents,
          {
            id: a.id,
            role: a.role,
            item: a.item,
            state: "idle",
            msgs: [{ from: "agent", text: `New ${a.role} here. What should I do?`, at: now() }],
          },
        ],
        started: [...s.started, a.id],
        feed: log({ item: a.item, kind: "turn", text: `You started a ${a.role}.`, ref: a.id, own: true }),
      };
    case "doc": {
      const doc = s.docs.find((d) => d.id === a.id);
      if (!doc) return s;
      return {
        ...s,
        docs: s.docs.map((d) => (d.id === a.id ? { ...d, body: a.body, editedAt: now() } : d)),
        feed: log({ item: doc.item, kind: "doc", text: `You edited ${doc.title}.`, ref: a.id, own: true }),
        done: tick(s.done, 3),
      };
    }
    case "task":
      return {
        ...s,
        tasks: s.tasks.map((t) => (t.id === a.task.id ? a.task : t)),
        feed: log({ item: a.task.item, kind: "task", text: `You changed ${a.task.name}.`, ref: a.task.id, own: true }),
        done: tick(s.done, 4),
      };
    case "mark":
      return { ...s, done: tick(s.done, a.journey) };
    case "seen":
      return { ...s, seen: s.feed.length };
  }
}

/** Canned replies, so a chat answers back. */
function replyTo(text: string) {
  const t = text.toLowerCase();
  if (t.includes("summary") || t.includes("happening")) return "Here's the latest: see the branch summary.";
  if (t.includes("?")) return "Good question. I'll check and come back to you.";
  return "On it.";
}

export function useWorld() {
  const [s, dispatch] = useReducer(reduce, undefined, initial);
  return useMemo(() => {
    /** Sends a message; the agent answers with `reply` if given, else a canned line. */
    const send = (agent: string, text: string, reply?: { text: string; card?: Card }) => {
      dispatch({ type: "send", agent, text });
      setTimeout(() => dispatch({ type: "reply", agent, ...(reply ?? { text: replyTo(text) }) }), 700);
    };
    return {
      ...s,
      summaries,
      item: (id: string) => items.find((i) => i.id === id),
      /** The nearest manager agent at or above the item. */
      managerOf: (id: string) =>
        pathOf(id)
          .reverse()
          .find((i) => i.manager)?.manager,
      children: (id?: string) => items.filter((i) => i.parent === id),
      /** The item and everything under it. */
      subtree: sub,
      path: pathOf,
      agent: (id: string) => s.agents.find((a) => a.id === id),
      agentsOf: (item: string) => s.agents.filter((a) => a.item === item),
      docsOf: (item: string) => s.docs.filter((d) => d.item === item),
      tasksOf: (item: string) => s.tasks.filter((t) => t.item === item),
      doc: (id: string) => s.docs.find((d) => d.id === id),
      task: (id: string) => s.tasks.find((t) => t.id === id),
      /** Questions still waiting on you, anywhere in the tree (or under `under`). */
      asks: (under?: string) =>
        s.agents.flatMap((a) =>
          a.msgs.flatMap((m, index) =>
            m.question && !m.question.answer && (!under || sub(under).includes(a.item))
              ? [{ agent: a, index, question: m.question }]
              : [],
          ),
        ),
      /** Answers a question; the agent takes it and replies, as after a message. */
      answer: (agent: string, index: number, answer: string) => {
        dispatch({ type: "answer", agent, index, answer });
        setTimeout(() => dispatch({ type: "reply", agent, text: `Going with “${answer}”. Carrying on.` }), 700);
      },
      send,
      start: (item: string, role: string) => {
        const id = nextId(role);
        dispatch({ type: "start", id, item, role });
        return id;
      },
      saveDoc: (id: string, body: string) => dispatch({ type: "doc", id, body }),
      saveTask: (task: Task) => dispatch({ type: "task", task }),
      mark: (journey: number) => dispatch({ type: "mark", journey }),
      markSeen: () => dispatch({ type: "seen" }),
      briefing: () => briefingOf(s),
    };
  }, [s]);
}
export type World = ReturnType<typeof useWorld>;

/**
 * The root briefing: what happened since you last looked, by top-level branch and then by item, and the
 * branches where nothing did.
 */
export function briefingOf(s: State) {
  const fresh = s.feed.slice(s.seen).filter((e) => !e.own);
  const branches = roots.map((r) => {
    const under = sub(r.id);
    const entries = fresh.filter((e) => under.includes(e.item));
    const changed = under.filter((id) => entries.some((e) => e.item === id));
    const quiet = items.filter((i) => i.parent === r.id && !sub(i.id).some((id) => changed.includes(id)));
    return { root: r, entries, quiet };
  });
  return {
    since: s.feed[s.seen - 1]?.at,
    active: branches.filter((b) => b.entries.length),
    quiet: branches.filter((b) => !b.entries.length).map((b) => b.root),
  };
}

function sub(id: string): string[] {
  return [id, ...items.filter((i) => i.parent === id).flatMap((c) => sub(c.id))];
}
function pathOf(id: string): Item[] {
  const item = items.find((i) => i.id === id);
  if (!item) return [];
  return [...(item.parent ? pathOf(item.parent) : []), item];
}
export const roots = items.filter((i) => !i.parent);
