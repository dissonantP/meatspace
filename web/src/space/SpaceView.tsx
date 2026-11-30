import { type CSSProperties, Fragment, useId, useRef, useState } from "react";
import { Chat } from "../chat/Chat";
import { ChatOptions } from "../chat/ChatOptions";
import { Files } from "../files/Files";
import { Link } from "../Link";
import { SearchField, SearchResults, useSpaceSearch } from "../navigator/SpaceSearch";
import { FILES_START, type FilesPlace, navigate, type Route } from "../route";
import { DOCK_DRAG } from "../shell/dockDrag";
import { SiteTab } from "../site/SiteTab";
import { OfflineChip } from "../spaces/HostOffline";
import type { Space, Spaces } from "../spaces/spaces";
import { Summary } from "../summary/Summary";
import { TasksTable } from "../tasks/TasksTable";
import { Menu, type MenuItem } from "../ui/Menu";
import { usePhone } from "../ui/phone";
import { spaceColorStyle } from "../ui/SpaceColorField";
import { StateIndicator } from "../ui/State";
import { EmptyState, ErrorState, LoadingState } from "../ui/StatePatterns";
import { type Tab, Tabs, tabId } from "../ui/Tabs";
import { useAtLeast } from "../ui/useAtLeast";
import { useDragWidth } from "../ui/useDragWidth";
import { Subspaces } from "./Subspaces";
import { useSide } from "./side";
import { Terminals } from "./Terminals";
import "../ui/crumbs.css";
import "./space.css";

/** The space's tabs, in the order the strip shows them. */
const TABS = [
  { value: "chat", label: "Chat" },
  { value: "files", label: "Files" },
  { value: "site", label: "Site" },
  { value: "terminals", label: "Terminals" },
  { value: "tasks", label: "Schedules" },
  { value: "subspaces", label: "Subspaces" },
  { value: "summary", label: "Summary" },
] as const satisfies Tab<string>[];
type TabName = (typeof TABS)[number]["value"];

/** What the pane beside the chat can show: any tab but the chat. */
const SIDE_TABS = [
  ...TABS.filter((t) => t.value !== "chat"),
  { value: "space", label: "Space" },
] as const satisfies Tab<string>[];
type SideTab = (typeof SIDE_TABS)[number]["value"];
const SIDE_VALUES = SIDE_TABS.map((t) => t.value);

/** On a phone, Summary comes right after Chat. */
const PHONE_TABS = [
  TABS[0],
  ...TABS.filter((t) => t.value === "summary"),
  ...TABS.slice(1).filter((t) => t.value !== "summary"),
];

type Props = {
  spaces: Spaces;
  /** Where opening a space goes. */
  routeTo: (id: string) => Route;
  /** The open tab, as the URL names it; the first tab when it names none (or none that exists). */
  tab?: string;
  onTab: (tab: TabName) => void;
  /** Where the Files tab is, as the URL says; Docs with nothing open when it says nothing. */
  files?: FilesPlace;
  onFiles: (place: FilesPlace, replace?: boolean) => void;
  /** The terminal open in the Terminals tab, as the URL says. */
  terminal?: string;
  onTerminal: (id: string | undefined, replace?: boolean) => void;
  /** Opens the new-space form with this parent. */
  onNewSpace: (parent: string) => void;
  /** The space's ⋯ menu, next to its title. */
  menuFor: (space: Space) => MenuItem[];
};

const tabOf = (name?: string): TabName => TABS.find((t) => t.value === name)?.value ?? TABS[0].value;

/** The open space, or the state pattern for why there isn't one, where the space would be. */
export function OpenSpace({ open, ...props }: Props & { open?: string }) {
  const { spaces } = props;
  const space = spaces.space(open);
  if (space) return <SpaceView space={space} {...props} />;
  return (
    <section className="ms-space">
      {spaces.error ? (
        <ErrorState message={spaces.error} onRetry={() => void spaces.refresh()} />
      ) : !spaces.spaces ? (
        <LoadingState />
      ) : open ? (
        <ErrorState message="This space doesn’t exist" />
      ) : (
        <EmptyState label="No space open" />
      )}
    </section>
  );
}

/**
 * An open space: a title row (its state, the breadcrumb of its ancestors, its name and ⋯ menu), its tabs
 * (with the chat's options at their end) and the open tab.
 * With room to spare, the chat has a second tab beside it (Summary unless another was picked).
 */
function SpaceView(props: Props & { space: Space }) {
  const { space, spaces, routeTo, tab: name, onTab, menuFor, files = FILES_START } = props;
  const tab = tabOf(name);
  const panel = useId();
  const phone = usePhone();
  const section = useRef<HTMLElement>(null);
  const probe = useRef<HTMLDivElement>(null);
  const roomy = useAtLeast(section, probe);
  const beside = roomy && !phone && tab === "chat";
  const side = useSide<SideTab>(SIDE_VALUES, "summary");
  const { panel: pane, width, grab } = useDragWidth<HTMLElement>(side.width, side.setWidth, "left");
  const sidePanel = useId();
  const [dropping, setDropping] = useState(false);
  const [siteOf, setSiteOf] = useState<string>();
  if (tab === "site" && siteOf !== space.id) setSiteOf(space.id);
  const siteSeen = tab === "site" || siteOf === space.id;
  return (
    <section
      ref={section}
      className="ms-space"
      aria-label={space.name}
      style={width ? ({ "--side-w": `${width}px` } as CSSProperties) : undefined}
    >
      <div ref={probe} className="ms-space-probe" aria-hidden />
      <header className={space.color ? "ms-space-head colored" : "ms-space-head"} style={spaceColorStyle(space.color)}>
        <div className="ms-space-titlebar">
          <span className="ms-icon">
            <StateIndicator state={space.state} dot />
          </span>
          <Breadcrumb ancestors={spaces.ancestorsOf(space)} routeTo={routeTo} />
          <h1 className="ms-space-title">
            <span className="ms-space-name">{space.name}</span>
          </h1>
          <OfflineChip host={space.offlineHost} />
          <Menu label="More" items={menuFor(space)} />
        </div>
        <div className="ms-space-tabrow">
          <Tabs label="Space" tabs={phone ? PHONE_TABS : TABS} value={tab} onChange={onTab} panel={panel} />
          {tab === "chat" && <ChatOptions />}
          {beside && (
            <div className="ms-space-side-tabs">
              <Tabs
                label="Beside the chat"
                tabs={SIDE_TABS}
                value={side.tab}
                onChange={side.setTab}
                panel={sidePanel}
              />
            </div>
          )}
        </div>
      </header>
      <div className="ms-space-split">
        <div className="ms-space-body" data-tab={tab} role="tabpanel" id={panel} aria-labelledby={tabId(panel, tab)}>
          {tab !== "site" && <TabBody {...props} tab={tab} files={files} />}
          {/* Once opened, the site stays mounted (hidden) while you use the other tabs, keeping its scroll, forms and scripts. */}
          {siteSeen && (
            <SiteTab key={space.id} space={space} onCreated={() => void spaces.refresh()} hidden={tab !== "site"} />
          )}
        </div>
        {beside && (
          <section
            ref={pane}
            className="ms-space-side"
            aria-label="Beside the chat"
            data-dropping={dropping || undefined}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes(DOCK_DRAG)) return;
              e.preventDefault();
              setDropping(true);
            }}
            onDragLeave={(e) => e.currentTarget.contains(e.relatedTarget as Node | null) || setDropping(false)}
            onDrop={(e) => {
              setDropping(false);
              const id = e.dataTransfer.getData(DOCK_DRAG);
              if (!id) return;
              e.preventDefault();
              side.setSpace(id);
              side.setTab("space");
            }}
          >
            <hr className="ms-grab ms-side-grab" aria-label="Resize the pane beside the chat" {...grab} />
            {side.tab === "space" ? (
              <OtherSpace {...props} id={side.space} onPick={side.setSpace} panel={sidePanel} />
            ) : (
              <Side key={space.id} {...props} sideTab={side.tab} panel={sidePanel} />
            )}
          </section>
        )}
      </div>
    </section>
  );
}

type BodyProps = Omit<Props, "tab" | "files"> & { space: Space; tab: TabName; files: FilesPlace };

/** What a tab shows. */
function TabBody({ space, spaces, routeTo, tab, files, onFiles, terminal, onTerminal, onNewSpace }: BodyProps) {
  switch (tab) {
    case "chat":
      return <Chat key={space.id} space={space} onChange={spaces.refresh} spaceOf={spaces.space} routeTo={routeTo} />;
    case "subspaces":
      return (
        <Subspaces space={space} subspaces={spaces.childrenOf(space.id)} routeTo={routeTo} onNewSpace={onNewSpace} />
      );
    case "summary":
      return <Summary spaceId={space.id} />;
    case "terminals":
      return <Terminals key={space.id} space={space} open={terminal} onOpen={onTerminal} />;
    case "tasks":
      return <TasksTable spaces={spaces} spaceId={space.id} />;
    case "site":
      return <SiteTab key={space.id} space={space} onCreated={() => void spaces.refresh()} />;
    case "files":
      return (
        <Files
          key={space.id}
          space={space}
          place={files}
          onPlace={onFiles}
          onChange={() => void spaces.refresh()}
          openElsewhere={(id, doc) => {
            const to = routeTo(id);
            if (to.view === "space") navigate({ ...to, tab: "files", files: { view: "docs", doc } });
          }}
        />
      );
  }
}

/**
 * What the pane beside the chat shows: the tab picked in its strip, which sits in the header beside the
 * space's. Where it is in Files or Terminals is its own, not the URL's, which is the chat's.
 */
function Side({ sideTab, panel, ...props }: Props & { space: Space; sideTab: TabName; panel: string }) {
  const [files, setFiles] = useState<FilesPlace>(FILES_START);
  const [terminal, setTerminal] = useState<string>();
  return (
    <div
      className="ms-space-body"
      data-tab={sideTab}
      role="tabpanel"
      id={panel}
      aria-labelledby={tabId(panel, sideTab)}
    >
      <TabBody {...props} tab={sideTab} files={files} onFiles={setFiles} terminal={terminal} onTerminal={setTerminal} />
    </div>
  );
}

/**
 * The pane's Space tab: another space beside this one, with its own tabs (starting on its chat). With none
 * picked it's just the search field (no body); a space can also be dropped on the pane from the dock.
 */
function OtherSpace({
  id,
  onPick,
  panel,
  ...props
}: Props & { space: Space; id?: string; onPick: (id?: string) => void; panel: string }) {
  const other = props.spaces.space(id);
  const [tab, setTab] = useState<TabName>("chat");
  const search = useSpaceSearch(props.spaces.spaces ?? [], (s) => {
    setTab("chat");
    onPick(s.id);
  });
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  if (!other)
    return (
      <div className="ms-other-pick">
        <SearchField search={search} inputRef={input} listId={listId} />
        {search.searching && <SearchResults search={search} listId={listId} />}
      </div>
    );
  return (
    <>
      <div className="ms-other-head">
        <h2 className="ms-other-title" title={other.name}>
          <StateIndicator state={other.state} dot />
          <span>{other.name}</span>
        </h2>
        <Link to={props.routeTo(other.id)}>Open</Link>
        <button type="button" onClick={() => onPick(undefined)}>
          Change
        </button>
      </div>
      <Tabs label={`${other.name} tabs`} tabs={TABS} value={tab} onChange={setTab} panel={panel} />
      <Side key={other.id} {...props} space={other} sideTab={tab} panel={panel} />
    </>
  );
}

/** The space's ancestors from the top, each a link to that space; nothing at the top level. */
function Breadcrumb({ ancestors, routeTo }: { ancestors: Space[]; routeTo: Props["routeTo"] }) {
  if (!ancestors.length) return null;
  return (
    <nav className="ms-crumbs" aria-label="Parent spaces">
      {ancestors.map((a) => (
        <Fragment key={a.id}>
          <Link to={routeTo(a.id)} title={a.name}>
            {a.name}
          </Link>
          <span className="ms-crumbs-sep">/</span>
        </Fragment>
      ))}
    </nav>
  );
}
