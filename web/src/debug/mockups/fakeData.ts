/** The fake world every mockup shares. Nothing here comes from the server. */

export type MockAgent = {
  id: string;
  role: string;
  state: "running" | "idle" | "asleep";
  lastMessage: string;
  /** The agent it reports to; none means it reports to you. */
  manager?: string;
};
export type MockTerminal = { name: string; command: string; running: boolean };

/** A work item: it can carry any of a doc, agents, a path and terminals, or nothing (just a group). */
export type MockNode = {
  id: string;
  name: string;
  doc?: string;
  path?: string;
  agents?: MockAgent[];
  terminals?: MockTerminal[];
  children?: MockNode[];
  /** The agent that owns the item; none means nobody does. */
  owner?: string;
  done?: boolean;
};

export const tree: MockNode[] = [
  {
    id: "repos",
    name: "Repos",
    children: [
      {
        id: "meatspace",
        name: "meatspace",
        path: "~/Projects/meatspace",
        owner: "ms-lead",
        doc: "# Meatspace\n\nA new agent harness on top of the agent CLIs.\n\n- Spec and tracker in the KB\n- Check: npm run check",
        agents: [
          { id: "ms-lead", role: "assistant", state: "idle", lastMessage: "Started a builder on the mockups task." },
          {
            id: "ms-b1",
            role: "builder",
            state: "running",
            lastMessage: "Running npm run check…",
            manager: "ms-lead",
          },
          { id: "ms-b2", role: "builder", state: "idle", lastMessage: "Merged build/010.", manager: "ms-lead" },
          { id: "ms-rev", role: "reviewer", state: "idle", lastMessage: "No blocking findings.", manager: "ms-lead" },
        ],
        terminals: [
          { name: "dev server", command: "npm run dev", running: true },
          { name: "shell", command: "fish", running: true },
        ],
      },
      {
        id: "herdr",
        name: "herdr",
        path: "~/Desktop/Projects/herdr",
        terminals: [{ name: "shell", command: "fish", running: false }],
      },
      { id: "old-site", name: "old-site", path: "~/Desktop/Projects/old-site", doc: "Archived.", done: true },
    ],
  },
  {
    id: "todos",
    name: "TODOs",
    children: [
      { id: "printer", name: "Fix the printer jam", doc: "Paper jams after long prints. Try a new roll first." },
      { id: "passport", name: "Renew passport", doc: "- Photo\n- Form DS-82\n- Mail by December" },
      { id: "flights", name: "Book flights", doc: "Booked: SFO to MNL, Dec 18.", done: true },
    ],
  },
  {
    id: "initiatives",
    name: "Initiatives",
    children: [
      {
        id: "tagalog",
        name: "Learn Tagalog",
        doc: "# Learn Tagalog\n\nGoal: hold a basic conversation by summer.",
        children: [
          {
            id: "lessons",
            name: "Daily lessons",
            owner: "tutor",
            doc: "One sheet a day on the receipt printer. Log of past lessons below.",
            agents: [{ id: "tutor", role: "tutor", state: "asleep", lastMessage: "Printed lesson 42: telling time." }],
          },
        ],
      },
      { id: "someday", name: "Someday", children: [] },
    ],
  },
  {
    id: "agents",
    name: "Agents",
    children: [
      {
        id: "process-engineer",
        name: "process engineer",
        owner: "pe",
        doc: "# Brief\n\nWatch the builders. Report where the process wastes time. Don't message them.",
        agents: [
          {
            id: "pe",
            role: "process engineer",
            state: "running",
            lastMessage: "Builders re-run the check 3x per task.",
          },
        ],
        children: [
          {
            id: "log-reader",
            name: "log reader",
            owner: "log",
            agents: [
              {
                id: "log",
                role: "log reader",
                state: "idle",
                lastMessage: "Summarised 120 activity events.",
                manager: "pe",
              },
            ],
          },
        ],
      },
    ],
  },
];

/** Something in the inbox that needs you or that you may want to see. */
export type InboxEntry = {
  id: string;
  kind: "question" | "permission" | "finished" | "report" | "stale";
  item: string;
  agent?: string;
  text: string;
  when: string;
  /** Answers you can give inline. */
  options?: string[];
};

export const inbox: InboxEntry[] = [
  {
    id: "i1",
    kind: "question",
    item: "meatspace",
    agent: "ms-b1",
    text: "Should the mockups share one item view?",
    when: "2m",
    options: ["Yes", "No, one each"],
  },
  {
    id: "i2",
    kind: "permission",
    item: "meatspace",
    agent: "ms-b1",
    text: "Run: sudo systemctl restart meatspace",
    when: "5m",
    options: ["Allow", "Deny"],
  },
  { id: "i3", kind: "finished", item: "meatspace", agent: "ms-b2", text: "Merged build/010 into main.", when: "20m" },
  {
    id: "i4",
    kind: "report",
    item: "process-engineer",
    agent: "pe",
    text: "Builders re-run the check 3x per task; suggest one run before review.",
    when: "1h",
  },
  { id: "i5", kind: "stale", item: "passport", text: "No change in 3 weeks. Due in December.", when: "3w" },
  { id: "i6", kind: "finished", item: "lessons", agent: "tutor", text: "Printed lesson 42: telling time.", when: "9h" },
];

/** Every node in the tree, depth first. */
export const allNodes = (nodes: MockNode[] = tree): MockNode[] =>
  nodes.flatMap((n) => [n, ...allNodes(n.children ?? [])]);
export const findNode = (id: string) => allNodes().find((n) => n.id === id);
export const allAgents = (): MockAgent[] => allNodes().flatMap((n) => n.agents ?? []);
export const agentById = (id: string) => allAgents().find((a) => a.id === id);
/** The node an agent's session lives in. */
export const nodeOfAgent = (id: string) => allNodes().find((n) => n.agents?.some((a) => a.id === id));
/** The top-level group a node sits under. */
export const groupOf = (id: string) => tree.find((g) => allNodes([g]).some((n) => n.id === id));

export const running = (n: MockNode) =>
  (n.agents?.some((a) => a.state === "running") ?? false) || (n.terminals?.some((t) => t.running) ?? false);

/** Items that carry something, as opposed to plain groups. */
export const carries = (n: MockNode) => Boolean(n.doc || n.agents || n.terminals || n.path);
