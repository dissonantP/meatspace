import { SPACE_COLORS, type SpaceColor } from "@meatspace/shared";
import { type CSSProperties, type ReactNode, useEffect, useRef, useState } from "react";
import { ChatOptions } from "../../chat/ChatOptions";
import { HostFolderBrowser } from "../../folders/FolderBrowser";
import { meatspaceHost } from "../../meatspaceHost";
import { Lines } from "../../navigator/SpaceRow";
import { MachineChip, MachineMark } from "../../spaces/MachineMark";
import { Count } from "../../ui/Count";
import { Dialog } from "../../ui/Dialog";
import { RadioOptions, Select, Switch, TextArea, TextField } from "../../ui/Field";
import { Icon, IconButton } from "../../ui/Icon";
import { InfoCard } from "../../ui/InfoCard";
import { ICONS, type IconName } from "../../ui/icons";
import { Menu, type MenuItem } from "../../ui/Menu";
import { Row } from "../../ui/Row";
import { SaveStatus } from "../../ui/SaveStatus";
import { type Segment, Segmented } from "../../ui/Segmented";
import { SpaceColorField } from "../../ui/SpaceColorField";
import { type SpaceState, STATE_WORDS, StateIndicator } from "../../ui/State";
import { EmptyState, ErrorState, LoadingState } from "../../ui/StatePatterns";
import { StatusMark } from "../../ui/StatusMark";
import { type Column, Table } from "../../ui/Table";
import { type Tab, Tabs } from "../../ui/Tabs";
import "./components.css";

/** The custom properties declared on `.ms` in the tokens stylesheet, in the order it declares them. */
function tokenNames(): string[] {
  const names = new Set<string>();
  for (const sheet of document.styleSheets) {
    for (const rule of sheet.cssRules) {
      if (!(rule instanceof CSSStyleRule) || !rule.selectorText.split(", ").includes(".ms")) continue;
      for (const prop of rule.style) if (prop.startsWith("--")) names.add(prop);
    }
  }
  return [...names];
}

const isColor = (value: string) => CSS.supports("color", value);
const isLength = (value: string) => CSS.supports("width", value);

type Tokens = { colors: string[]; fontSizes: string[]; sizes: string[] };

/** The tokens, sorted into what the page shows them as, read from `root`'s computed style. */
function useTokens(root: HTMLElement | null): Tokens | undefined {
  const [tokens, setTokens] = useState<Tokens>();
  useEffect(() => {
    if (!root) return;
    const style = getComputedStyle(root);
    const value = (name: string) => style.getPropertyValue(name).trim();
    const names = tokenNames();
    setTokens({
      colors: names.filter((n) => isColor(value(n))),
      fontSizes: names.filter((n) => n.startsWith("--fs")),
      sizes: names.filter((n) => !n.startsWith("--fs") && n !== "--u" && isLength(value(n))),
    });
  }, [root]);
  return tokens;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="cp-section">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

/** Its size in px, measured from a box styled with it, since the token itself is a calc in rem. */
function Measured({ name }: { name: string }) {
  const bar = useRef<HTMLSpanElement>(null);
  const [px, setPx] = useState<number>();
  // Debug mounts views hidden, and the phone sizes and text size change them, so measure on every resize.
  useEffect(() => {
    const el = bar.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setPx(el.getBoundingClientRect().width));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="cp-size">
      <span className="cp-bar" style={{ width: `var(${name})` }} ref={bar} />
      <code>{name}</code>
      <span className="cp-muted">{px === undefined ? "" : `${Math.round(px * 100) / 100}px`}</span>
    </div>
  );
}

function Buttons() {
  const variants = ["", "primary", "danger", "ghost"];
  const label = (v: string) => (v ? `${v.charAt(0).toUpperCase()}${v.slice(1)}` : "Default");
  return (
    <div className="cp-grid">
      {[false, true].map((disabled) => (
        <div key={String(disabled)} className="cp-line">
          {variants.map((v) => (
            <button key={v} type="button" className={v} disabled={disabled}>
              {label(v)}
            </button>
          ))}
          {variants.map((v) => (
            <IconButton
              key={`icon-${v}`}
              name="plus"
              label={`New space (${v || "default"})`}
              className={v || undefined}
              disabled={disabled}
            />
          ))}
          <span className="cp-muted">{disabled ? "disabled" : "enabled"}</span>
        </div>
      ))}
    </div>
  );
}

function Icons() {
  return (
    <div className="cp-icons">
      {(Object.keys(ICONS) as IconName[]).map((name) => (
        <div key={name} className="cp-icon">
          <Icon name={name} />
          <code>{name}</code>
        </div>
      ))}
    </div>
  );
}

function States() {
  return (
    <div className="cp-grid">
      {(Object.keys(STATE_WORDS) as SpaceState[]).map((state) => (
        <div key={state} className="cp-line">
          <span className="ms-icon">
            <StateIndicator state={state} dot />
          </span>
          <StateIndicator state={state} />
        </div>
      ))}
    </div>
  );
}

const ROLES = [
  { value: "assistant", label: "assistant" },
  { value: "builder", label: "builder" },
  { value: "reviewer", label: "reviewer" },
  { value: "qa", label: "qa" },
];
const HEAR_OPTIONS = [
  { value: "next", label: "With next message" },
  { value: "schedule", label: "On a schedule" },
  { value: "enough", label: "Once enough has changed" },
  { value: "never", label: "Never" },
];

function Inputs() {
  const [role, setRole] = useState("builder");
  const [hear, setHear] = useState("next");
  const [on, setOn] = useState(true);
  const [off, setOff] = useState(false);
  return (
    <div className="cp-fields">
      <TextField label="Text" defaultValue="Text" />
      <TextField label="Placeholder" placeholder="Placeholder" />
      <TextField label="Invalid" invalid defaultValue="Invalid" />
      <TextField label="Disabled" disabled defaultValue="Disabled" />
      <Select label="Select" options={ROLES} value={role} onChange={setRole} />
      <RadioOptions label="Radio options" options={HEAR_OPTIONS} value={hear} onChange={setHear} />
      <Switch label="Switch on" checked={on} onChange={setOn} />
      <Switch label="Switch off" checked={off} onChange={setOff} />
      <TextArea label="Text area (mono)" mono rows={3} defaultValue="Instructions" />
      <SaveStatus state={{ saving: false }} />
      <SaveStatus state={{ saving: true }} />
      <SaveStatus
        state={{ saving: false, error: "it changed on disk" }}
        action={<button type="button">Reload</button>}
      />
      <label className="cp-line">
        <input type="checkbox" defaultChecked /> Checkbox
      </label>
    </div>
  );
}

function SettingsDialog({ onClose }: { onClose: () => void }) {
  const [role, setRole] = useState("builder");
  const [hear, setHear] = useState("next");
  const [nosleep, setNosleep] = useState(false);
  return (
    <Dialog title="Space settings" primary="Save" onPrimary={onClose} onClose={onClose}>
      <TextField label="Name" required defaultValue="meatspace" />
      <Select label="Role" options={ROLES} value={role} onChange={setRole} />
      <RadioOptions label="Hear about subspaces" options={HEAR_OPTIONS} value={hear} onChange={setHear} />
      <Switch label="Never sleep" checked={nosleep} onChange={setNosleep} />
    </Dialog>
  );
}

function Dialogs() {
  const [open, setOpen] = useState<"save" | "delete" | "settings" | "show">();
  const [name, setName] = useState("meatspace");
  const close = () => setOpen(undefined);
  return (
    <div className="cp-line">
      <button type="button" onClick={() => setOpen("save")}>
        Open dialog
      </button>
      <button type="button" onClick={() => setOpen("delete")}>
        Open delete dialog
      </button>
      <button type="button" onClick={() => setOpen("settings")}>
        Open form dialog
      </button>
      <button type="button" onClick={() => setOpen("show")}>
        Open narrow show-only dialog
      </button>
      {open === "save" && (
        <Dialog title="Rename space" primary="Save" primaryDisabled={!name.trim()} onPrimary={close} onClose={close}>
          <input aria-label="Name" value={name} onChange={(e) => setName(e.target.value)} />
        </Dialog>
      )}
      {open === "delete" && (
        <Dialog title="Delete meatspace?" primary="Delete" danger onPrimary={close} onClose={close}>
          Its subspaces are deleted with it.
        </Dialog>
      )}
      {open === "settings" && <SettingsDialog onClose={close} />}
      {open === "show" && (
        <Dialog title="About meatspace" narrow onClose={close}>
          Created 2026-11-22 on the Pi.
        </Dialog>
      )}
    </div>
  );
}

/** The real folder browser on this machine's folders, showing what it returns. */
function FolderBrowserSample() {
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState<string>();
  return (
    <div className="cp-line">
      <button type="button" onClick={() => setOpen(true)}>
        Open folder browser
      </button>
      <span className="cp-muted">Chosen: {chosen ?? "nothing yet"}</span>
      {open && (
        <HostFolderBrowser
          host={meatspaceHost()}
          onChoose={(path) => {
            setChosen(path);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
    </div>
  );
}

function StatePatterns() {
  const [clicked, setClicked] = useState<Record<string, number>>({});
  const click = (name: string) => () => setClicked((c) => ({ ...c, [name]: (c[name] ?? 0) + 1 }));
  return (
    <div className="cp-grid">
      <EmptyState label="No subspaces" />
      <EmptyState
        icon="globe"
        label="No site"
        action={
          <button type="button" className="primary" onClick={click("Create site")}>
            Create site
          </button>
        }
      />
      <LoadingState />
      <ErrorState message="ENOENT: no such file or directory, open 'site/index.html'" onRetry={click("Retry")} />
      <ErrorState message="Space not found" />
      <ErrorState message="Couldn't unpin" onDismiss={click("Dismiss")} />
      <span className="cp-muted" data-testid="state-clicks">
        {Object.entries(clicked)
          .map(([name, n]) => `${name} ×${n}`)
          .join(", ") || "no clicks"}
      </span>
    </div>
  );
}

const HEAR =
  "Sets when this space's agent hears what changed in its subspaces. “With next message” waits for you: it adds what's new since the last briefing to your next message (each space keeps a bookmark), or nothing if nothing changed. “On a schedule” and “Once enough has changed” put a briefing in the agent's queue and wake it: on the schedule, or after the set number of turns end (or crash) in its subspaces. Nothing is sent twice.";
const SUMMARY =
  "A space summary is a short note on where a space stands: what it's doing, what changed, and anything blocked. The summarizer writes it from the space's session log and updates it as the session goes on. It shows on the space's Summary tab and is what briefings are built from.";

/** Two labels with info icons, the second at the right edge to show the card staying on screen. */
function InfoCards() {
  return (
    <div className="cp-line cp-spread">
      <span className="cp-line">
        Hear about subspaces <InfoCard label="Hear about subspaces">{HEAR}</InfoCard>
      </span>
      <span className="cp-line">
        Summary prompt <InfoCard label="Summary prompt">{SUMMARY}</InfoCard>
      </span>
    </div>
  );
}

/** A space's ⋯ menu, as the wireframe has it; `picked` gets the item's label. */
const spaceMenu = (picked: (label: string) => void): MenuItem[] =>
  (
    [
      ["New subspace", "plus"],
      ["Settings", "sliders"],
      ["Move to…", "move"],
      ["Delete", "trash"],
    ] as const
  ).map(([label, icon]) => ({ label, icon, danger: label === "Delete", onSelect: () => picked(label) }));

/** Two menus, the second at the right edge, to show them staying on screen. */
function Menus() {
  const [picked, setPicked] = useState("nothing yet");
  const menu = (name: string) => spaceMenu((item) => setPicked(`${item} on ${name}`));
  return (
    <div className="cp-grid">
      <div className="cp-line cp-spread">
        <span className="cp-line">
          Meatspace <Menu label="Meatspace menu" items={menu("Meatspace")} />
        </span>
        <span className="cp-line">
          Server <Menu label="Server menu" items={menu("Server")} />
        </span>
      </div>
      <span className="cp-muted">Picked: {picked}</span>
    </div>
  );
}

type OutlineItem = {
  name: string;
  depth: number;
  state: SpaceState;
  lines: ("pass" | "tee" | "ell" | undefined)[];
  caret?: "down" | "right";
};
const OUTLINE: OutlineItem[] = [
  { name: "Home", depth: 0, state: "idle", lines: [], caret: "down" },
  { name: "Projects", depth: 1, state: "idle", lines: ["tee"], caret: "down" },
  { name: "Meatspace", depth: 2, state: "working", lines: ["pass", "tee"] },
  { name: "Server", depth: 2, state: "idle", lines: ["pass", "ell"], caret: "right" },
  { name: "Notes", depth: 1, state: "new", lines: ["ell"] },
];

/** The sidebar's outline: connector lines, the state slot, the name, then the caret. */
function Outline() {
  return (
    <div className="ms-nav-list ms-nav-tree cp-rows">
      {OUTLINE.map((o) => (
        <Row
          key={o.name}
          depth={o.depth}
          selected={o.name === "Meatspace"}
          onOpen={() => {}}
          actions={o.caret && <IconButton name={o.caret} label={o.name} className="ghost ms-nav-caret" />}
          icons={
            <>
              <Lines lines={o.lines} />
              <span className="ms-icon">
                <StateIndicator state={o.state} dot />
              </span>
            </>
          }
        >
          {o.name}
        </Row>
      ))}
    </div>
  );
}

const LONG = "Meatspace server rewrite: spaces store, migrations and the reporting summarizer";

function Rows() {
  const [opened, setOpened] = useState("nothing yet");
  const [more, setMore] = useState("");
  const open = (name: string) => () => setOpened(name);
  const menu = (name: string) => spaceMenu((item) => setMore(`${item} on ${name}`));
  const chevron = (name: string) => (
    <IconButton name="right" label="Show subspaces" className="ghost" onClick={() => setMore(`chevron on ${name}`)} />
  );
  const insideWorking = (name: string) => (
    <IconButton
      name="right"
      label="Show subspaces. Something inside is working"
      className="ghost ms-inside-working"
      onClick={() => setMore(`chevron on ${name}`)}
    />
  );
  const blank = <span className="ms-icon" />;
  const dot = (state: SpaceState) => (
    <span className="ms-icon">
      <StateIndicator state={state} dot />
    </span>
  );
  return (
    <div className="cp-grid">
      <div className="cp-rows">
        <Row muted>Home › Projects › Shippable › Meatspace › Server</Row>
        <Row
          raised
          icons={
            <>
              {blank}
              {dot("working")}
            </>
          }
          onOpen={open("Meatspace")}
          menu={menu("Meatspace")}
        >
          Meatspace
        </Row>
        <Row
          color="amber"
          icons={
            <>
              {chevron("Design")}
              {dot("blocked")}
            </>
          }
          onOpen={open("Design")}
          menu={menu("Design")}
        >
          Design
        </Row>
        <Row
          selected
          color="cyan"
          icons={
            <>
              {chevron("Server")}
              {dot("working")}
            </>
          }
          onOpen={open("Server")}
          menu={menu("Server")}
        >
          Server
        </Row>
        <Row
          icons={
            <>
              {insideWorking("Projects")}
              {dot("idle")}
            </>
          }
          onOpen={open("Projects")}
          menu={menu("Projects")}
        >
          Projects (collapsed, something inside is working)
        </Row>
        <Row
          icons={
            <>
              {blank}
              {dot("idle")}
            </>
          }
          onOpen={open(LONG)}
          menu={menu(LONG)}
        >
          {LONG}
        </Row>
        <Row
          icons={
            <>
              {blank}
              {dot("new")}
            </>
          }
          onOpen={open("Landing page")}
          menu={menu("Landing page")}
        >
          Landing page
        </Row>
        <Row
          disabled
          icons={
            <>
              {blank}
              {dot("idle")}
            </>
          }
          onOpen={open("Archive")}
          menu={menu("Archive")}
        >
          Archive (disabled)
        </Row>
        <Row icons={<Icon name="page" />} onOpen={open("Notes")} menu={menu("Notes")}>
          Notes on the reporting summarizer and how briefings are built from branch summaries
        </Row>
        <Row icons={<Icon name="clock" />}>Daily digest, not openable</Row>
        <Row icons={<MachineSample />}>On another machine</Row>
        <Row icons={<Icon name="clock" />}>
          Its header's name for it <MachineChip space={{ host: "debian" }} />
        </Row>
        <Row icons={<StatusMark tone="ok" label="Ready" />}>Status: ready</Row>
        <Row icons={<StatusMark tone="bad" label="Not logged in" />}>Status: not logged in</Row>
        <Row icons={<StatusMark tone="off" label="Not found" />} muted>
          Status: not found
        </Row>
      </div>
      <span className="cp-muted">
        Opened: {opened}
        {more && ` · ${more}`}
      </span>
    </div>
  );
}

type Mode = "columns" | "folders" | "new";
type View = "docs" | "site" | "all";

/** A sidebar row's state slot with another machine's mark. */
const MachineSample = () => (
  <>
    <span className="ms-icon" />
    <MachineMark space={{ host: "debian", machineCode: "D" }} />
  </>
);

function SpaceColors() {
  const [color, setColor] = useState<SpaceColor>();
  return (
    <>
      <SpaceColorField value={color} onChange={setColor} />
      <div className="cp-rows">
        {SPACE_COLORS.map((c, i) => (
          <Row key={c} color={c} selected={i === 4} onOpen={() => setColor(c)}>
            {`${c.charAt(0).toUpperCase()}${c.slice(1)}${i === 4 ? " (selected)" : ""}`}
          </Row>
        ))}
      </div>
    </>
  );
}

function SegmentedControls() {
  const [mode, setMode] = useState<Mode>("columns");
  const [view, setView] = useState<View>("docs");
  const modes: Segment<Mode>[] = [
    { value: "columns", label: "Columns" },
    { value: "folders", label: "Folders" },
    { value: "new", label: "What's new", count: 3 },
  ];
  const views: Segment<View>[] = [
    { value: "docs", label: "Docs" },
    { value: "site", label: "Site" },
    { value: "all", label: "All" },
  ];
  return (
    <div className="cp-grid">
      <Segmented label="Navigator mode" segments={modes} value={mode} onChange={setMode} />
      <Segmented label="Files view" segments={views} value={view} onChange={setView} />
      <span className="cp-muted" data-testid="segmented-value">
        {mode}, {view}
      </span>
    </div>
  );
}

const SAMPLE_TABS: Tab<string>[] = ["Chat", "Files", "Site", "Terminals", "Tasks", "Subspaces", "Summary"].map(
  (label) => ({ value: label.toLowerCase(), label }),
);

/** A strip that fits, and the same in a narrow box, where it scrolls and fades at the side with more. */
function TabStrips() {
  const [tab, setTab] = useState("chat");
  return (
    <div className="cp-grid">
      <Tabs label="Space" tabs={SAMPLE_TABS} value={tab} onChange={setTab} panel="cp-tabs-panel" />
      <div className="cp-narrow">
        <Tabs label="Space, narrow" tabs={SAMPLE_TABS} value={tab} onChange={setTab} panel="cp-tabs-panel" />
      </div>
      <span className="cp-muted" id="cp-tabs-panel">
        {tab}
      </span>
    </div>
  );
}

type SampleTask = {
  id: string;
  name: string;
  space: string;
  when: string;
  last: SpaceState;
  bell: boolean;
  runs: number;
};

const SAMPLE_TASKS: SampleTask[] = [
  {
    id: "backup",
    name: "Nightly backup",
    space: "Home",
    when: "every day at 03:00",
    last: "idle",
    bell: true,
    runs: 214,
  },
  {
    id: "deps",
    name: "Check dependency updates across every repo in the GitHub repos space",
    space: "GitHub repos",
    when: "every Monday",
    last: "blocked",
    bell: false,
    runs: 9,
  },
  {
    id: "digest",
    name: "Morning digest",
    space: "Home",
    when: "every 6 hours",
    last: "working",
    bell: true,
    runs: 1038,
  },
];

const TASK_COLUMNS: Column<SampleTask>[] = [
  {
    key: "bell",
    kind: "slot",
    header: <Icon name="bell" label="Shows in What's new" />,
    cell: (t) => t.bell && <Icon name="bell" label="Shows in What's new" />,
  },
  { key: "name", header: "Name", kind: "main", cell: (t) => t.name },
  { key: "space", header: "Space", kind: "secondary", cell: (t) => t.space },
  { key: "when", header: "Schedule", kind: "secondary", cell: (t) => t.when },
  { key: "runs", header: "Runs", kind: "num", cell: (t) => t.runs, sortValue: (t) => t.runs },
  { key: "last", header: "Last run", cell: (t) => <StateIndicator state={t.last} /> },
];

function Tables() {
  const [event, setEvent] = useState("nothing yet");
  return (
    <div className="cp-grid">
      <Table
        columns={TASK_COLUMNS}
        rows={SAMPLE_TASKS}
        rowKey={(t) => t.id}
        rowLabel={(t) => `Edit ${t.name}`}
        onOpen={(t) => setEvent(`opened ${t.name}`)}
        action={(t) => (
          <IconButton
            name="play"
            label={`Run ${t.name} now`}
            className="ghost"
            onClick={() => setEvent(`ran ${t.name}`)}
          />
        )}
      />
      <span className="cp-muted" data-testid="table-event">
        {event}
      </span>
    </div>
  );
}

/** The App's tokens and shared components in each of their states, for reviewing them. */
export function Components() {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const tokens = useTokens(root);
  return (
    <div className="ms cp" ref={setRoot}>
      {tokens && (
        <>
          <Section title="Colors">
            <div className="cp-swatches">
              {tokens.colors.map((n) => (
                <div key={n} className="cp-swatch">
                  <span style={{ "--swatch": `var(${n})` } as CSSProperties} />
                  <code>{n}</code>
                </div>
              ))}
            </div>
          </Section>
          <Section title="Type">
            {tokens.fontSizes.map((n) => (
              <div key={n} className="cp-type" style={{ fontSize: `var(${n})` }}>
                <code>{n}</code> The agent finished the build
              </div>
            ))}
            <div className="cp-line">
              <span>Archivo 400</span> <b>Archivo 600</b> <code className="cp-mono">mono 0123</code>
            </div>
          </Section>
          <Section title="Sizes">
            {tokens.sizes.map((n) => (
              <Measured key={n} name={n} />
            ))}
          </Section>
        </>
      )}
      <Section title="Buttons">
        <Buttons />
      </Section>
      <Section title="Info card">
        <InfoCards />
      </Section>
      <Section title="Menu">
        <Menus />
      </Section>
      <Section title="Options popover">
        <div className="cp-line">
          Chat options <ChatOptions />
        </div>
      </Section>
      <Section title="Icons">
        <Icons />
      </Section>
      <Section title="States">
        <States />
      </Section>
      <Section title="Count">
        <div className="cp-line">
          {[3, 12, 128].map((n) => (
            <Count key={n} n={n} />
          ))}
          <button type="button">
            What's new <Count n={3} />
          </button>
        </div>
      </Section>
      <Section title="Rows">
        <Rows />
      </Section>
      <Section title="Outline">
        <Outline />
      </Section>
      <Section title="Fields">
        <Inputs />
      </Section>
      <Section title="Dialog">
        <Dialogs />
      </Section>
      <Section title="Folder browser">
        <FolderBrowserSample />
      </Section>
      <Section title="Space color">
        <SpaceColors />
      </Section>
      <Section title="Segmented control">
        <SegmentedControls />
      </Section>
      <Section title="Tabs">
        <TabStrips />
      </Section>
      <Section title="Table">
        <Tables />
      </Section>
      <Section title="Empty, loading and error">
        <StatePatterns />
      </Section>
    </div>
  );
}
